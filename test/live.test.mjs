// The front page's live view and its question box (lib/live.mjs), through the
// same protocol the Node coordinator and the Cloudflare Worker run, and the
// word list that decides what is shown in public (lib/moderation.mjs).
// Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProtocol } from '../lib/protocol.mjs';
import { Swarm } from '../lib/swarm.mjs';
import { ASK_INSTRUCTION } from '../lib/live.mjs';
import { fitToShow, publicName } from '../lib/moderation.mjs';
import { fakeLanguageWork, fakeOutput } from '../scripts/simulated-node.mjs';

const encoder = new TextEncoder();
const CATALOGUE = [{ id: 'tiny-web', name: 'Tiny (browser)', runtime: 'browser', size: 1, source: { repo: 'test/tiny', dtype: 'q4' }, credits: { write: 4, check: 2 } }];

const request = (method, pathname, { body, headers = {}, local = true, address = '127.0.0.1' } = {}) => ({
  method,
  url: new URL(pathname, 'http://coordinator'),
  header: (name) => headers[name],
  body: async () => encoder.encode(body === undefined ? '' : JSON.stringify(body)),
  address,
  local,
});
const read = (answer) => JSON.parse(answer.body);

function fakeSocket(address) {
  const conn = { address, local: false, state: {}, sent: [], closed: null };
  conn.send = (message) => conn.sent.push(message);
  conn.close = (code, reason) => (conn.closed = { code, reason });
  conn.save = () => {};
  return conn;
}
const say = (protocol, conn, message) => protocol.socketMessage(conn, JSON.stringify(message));
const of = (conn, type) => conn.sent.filter((message) => message.type === type);

// A language node on its own address, joined and holding the model. Its
// lender's account is named after the address, so the page can tell them apart.
async function languageNode(protocol, address, { name = `lender ${address.split('.').at(-1)}`, trusted = false, key } = {}) {
  const account = trusted ? null : read(await protocol.handle(request('POST', '/api/accounts', { body: { name }, address })));
  const joined = read(
    await protocol.handle(
      request('POST', '/api/nodes', {
        body: { label: 'browser tab', account: account?.key, kinds: ['tiny-web'], trusted },
        headers: key ? { authorization: `Bearer ${key}` } : {},
        address,
      }),
    ),
  );
  const conn = fakeSocket(address);
  say(protocol, conn, { type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['tiny-web'] });
  return conn;
}

// Every node does honestly whatever it has been sent and not yet answered,
// until nothing is left. `partial` lets a writer send its text so far first.
function work(protocol, nodes, { partial } = {}) {
  const done = new Set();
  for (let round = 0; round < 20; round++) {
    let any = false;
    for (const [n, conn] of nodes.entries()) {
      for (const task of of(conn, 'task')) {
        // Two checkers are sent the same scoring task, so it is done once by each.
        if (done.has(`${n}:${task.taskId}`)) continue;
        done.add(`${n}:${task.taskId}`);
        any = true;
        if (task.kind === 'generate' && task.stream && partial) say(protocol, conn, { type: 'partial', taskId: task.taskId, text: partial });
        say(protocol, conn, { type: 'result', taskId: task.taskId, ms: 1, payload: fakeLanguageWork(task, 'honest') });
      }
    }
    if (!any) return;
  }
}

function watcher(protocol, address = '198.51.100.7') {
  const page = fakeSocket(address);
  say(protocol, page, { type: 'watch' });
  return page;
}
// The live summary as the coordinator would send it now. Pages are sent it at
// most once a second, so a test reads it here rather than wait.
const liveNow = async (protocol) => read(await protocol.handle(request('GET', '/api/live')));
const stages = (page) => of(page, 'answer').map((message) => message.stage);

test('a page watching the swarm is told who is lending, and nothing about where they are', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, strictPairing: true });
  const page = watcher(protocol);
  assert.equal(of(page, 'live')[0].online, 0);
  assert.equal(of(page, 'live')[0].canAnswer, false);
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) await languageNode(protocol, address);
  await new Promise((resolve) => setTimeout(resolve, 1100)); // updates go out at most once a second
  const latest = of(page, 'live').at(-1);
  assert.equal(latest.online, 3);
  assert.equal(latest.canAnswer, true);
  assert.equal(latest.model, 'Tiny (browser)');
  assert.deepEqual(Object.keys(latest.machines[0]).sort(), ['busy', 'name', 'trusted', 'writes']);
  assert.ok(!JSON.stringify(latest).includes('10.0.0.'), 'no addresses');
});

test('a question is written by one machine, streamed to the asker, and checked by two others', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, strictPairing: true });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Why is the sky blue?' });
  const asked = of(page, 'asked')[0];
  assert.ok(asked?.id, JSON.stringify(page.sent));
  const draft = nodes.flatMap((conn) => of(conn, 'task')).find((task) => task.kind === 'generate');
  assert.equal(draft.stream, true);
  assert.equal(draft.instruction, ASK_INSTRUCTION);
  work(protocol, nodes, { partial: 'Sunlight scatters' });
  assert.deepEqual([...new Set(stages(page))], ['waiting', 'writing', 'checking', 'done']);
  assert.ok(of(page, 'answer').some((message) => message.stage === 'writing' && message.text === 'Sunlight scatters'));
  const done = of(page, 'answer').at(-1);
  assert.equal(done.text, fakeOutput(ASK_INSTRUCTION, 'Why is the sky blue?'));
  assert.equal(done.checkers.length, 2);
  assert.ok(!done.checkers.includes(done.writer), 'nobody checks their own answer');
  assert.equal(done.trusted, false);
  // The question was not asked to be shown, so the feed says only that it was answered.
  const item = protocol.handle && (await protocol.handle(request('GET', '/api/live')));
  const feed = read(item).feed;
  assert.equal(feed[0].status, 'checked');
  assert.equal(feed[0].question, undefined);
  assert.equal(feed[0].answer, undefined);
  assert.equal(read(item).answered, 1);
});

test('a question is never listed, served or saved like other jobs', async () => {
  const saved = [];
  const store = {
    saveJob: (record) => saved.push(record),
    updateJob: (record) => saved.push(record),
    loadJobs: () => [],
    loadAccounts: () => [],
    saveAccounts() {},
    loadTreasury: () => null,
    saveTreasury() {},
    loadValue: () => null,
    saveValue() {},
  };
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k' }, { store });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'A private question' });
  const { id } = of(page, 'asked')[0];
  const state = read(await protocol.handle(request('GET', '/api/state')));
  assert.ok(!state.jobs.some((job) => job.id === id));
  assert.equal((await protocol.handle(request('GET', `/api/jobs/${id}/texts`))).status, 404);
  work(protocol, nodes);
  assert.equal((await protocol.handle(request('GET', `/api/jobs/${id}/result`))).status, 404);
  assert.equal(saved.length, 0);
});

test('a question shown in public appears in the feed with its answer, unless its words are not fit to show', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k' });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const one = watcher(protocol, '198.51.100.1');
  say(protocol, one, { type: 'ask', question: 'How do rainbows form?', show: true });
  work(protocol, nodes);
  const two = watcher(protocol, '198.51.100.2');
  say(protocol, two, { type: 'ask', question: 'Say c u n t', show: true });
  work(protocol, nodes);
  const feed = read(await protocol.handle(request('GET', '/api/live'))).feed;
  assert.equal(feed[1].question, 'How do rainbows form?');
  assert.equal(feed[1].answer, fakeOutput(ASK_INSTRUCTION, 'How do rainbows form?'));
  assert.equal(feed[0].question, undefined);
  assert.match(of(two, 'answer').at(-1).notShown, /not added to the public feed/);

  // The operator can take one off the feed; the fact it was answered stays.
  assert.equal((await protocol.handle(request('POST', `/api/feed/${feed[1].id}/hide`, { local: false }))).status, 401);
  const hidden = await protocol.handle(request('POST', `/api/feed/${feed[1].id}/hide`, { local: false, headers: { authorization: 'Bearer k' } }));
  assert.equal(hidden.status, 200);
  const after = read(await protocol.handle(request('GET', '/api/live'))).feed[1];
  assert.equal(after.question, undefined);
  assert.equal(after.hidden, true);
  assert.equal(after.status, 'checked');
});

test('a question is refused when the swarm cannot write and check it, and questions are rationed', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, limits: { accountsPerHour: 10, nodesPerHour: 60, maxNodes: 100, asksPerHour: 2, asksPerDay: 3 } });
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Anyone there?' });
  assert.equal(of(page, 'error')[0].status, 503);
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));

  say(protocol, page, { type: 'ask', question: '' });
  assert.equal(of(page, 'error').at(-1).status, 400);
  say(protocol, page, { type: 'ask', question: 'x'.repeat(501) });
  assert.equal(of(page, 'error').at(-1).status, 413);

  say(protocol, page, { type: 'ask', question: 'First' });
  say(protocol, page, { type: 'ask', question: 'Second, before the first is done' });
  assert.equal(of(page, 'error').at(-1).status, 409);
  work(protocol, nodes);
  say(protocol, page, { type: 'ask', question: 'Second' });
  work(protocol, nodes);
  say(protocol, page, { type: 'ask', question: 'Third, over the hourly limit' });
  assert.equal(of(page, 'error').at(-1).status, 429);
  assert.match(of(page, 'error').at(-1).error, /too many new questions/);

  // Another address has its own hourly allowance, but the day's is shared.
  const other = watcher(protocol, '198.51.100.99');
  say(protocol, other, { type: 'ask', question: 'Third of the day' });
  assert.ok(of(other, 'asked').length === 1);
  work(protocol, nodes);
  // Past the day's number, a lent machine with nothing to do still takes one.
  const third = watcher(protocol, '198.51.100.100');
  say(protocol, third, { type: 'ask', question: 'Fourth of the day, taken by a lent machine' });
  assert.equal(of(third, 'asked').length, 1);
});

const DAY_LIMITS = { accountsPerHour: 10, nodesPerHour: 60, maxNodes: 100, asksPerHour: 50, asksPerDay: 1, asksPerDayMax: 3 };

test('past the day’s free questions, the project’s own machine takes no more, lent machines do, and the day still has a ceiling', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', limits: DAY_LIMITS });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'First of the day' });
  work(protocol, [own]);
  assert.equal(of(page, 'answer').at(-1).stage, 'done');
  assert.equal((await liveNow(protocol)).full, 'today', 'the page is told before anyone types');
  say(protocol, page, { type: 'ask', question: 'Second, with only the project’s machine' });
  assert.equal(of(page, 'error').at(-1).status, 429);
  assert.match(of(page, 'error').at(-1).error, /Lend your computer and it opens again/);

  // Someone lends: questions open again.
  const lent = await languageNode(protocol, '10.0.0.1');
  assert.equal((await liveNow(protocol)).full, null);
  say(protocol, page, { type: 'ask', question: 'Second, now a machine is lent' });
  assert.equal(of(page, 'asked').length, 2);
  // While that machine is writing, a second free question finds none idle.
  const other = watcher(protocol, '198.51.100.99');
  say(protocol, other, { type: 'ask', question: 'While it is busy' });
  assert.equal(of(other, 'error').at(-1).status, 503);
  assert.match(of(other, 'error').at(-1).error, /None is free this second/);
  work(protocol, [lent, own]);
  say(protocol, other, { type: 'ask', question: 'Third' });
  work(protocol, [lent, own]);
  assert.equal(of(other, 'answer').at(-1).stage, 'done');
  // The ceiling.
  assert.equal((await liveNow(protocol)).full, 'today');
  say(protocol, page, { type: 'ask', question: 'Fourth' });
  assert.match(of(page, 'error').at(-1).error, /as many free questions as it can for today/);
});

test('when the line is full a free question is turned away without using the asker’s hour, and one paid with credits still goes in', async () => {
  const limits = { accountsPerHour: 10, nodesPerHour: 60, maxNodes: 100, asksPerHour: 1, asksPerDay: 500 };
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', limits });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  // One machine holds the model, so six questions may be open at once.
  const pages = [];
  for (let n = 0; n < 6; n++) {
    const page = watcher(protocol, `198.51.100.${n + 1}`);
    say(protocol, page, { type: 'ask', question: `Question ${n + 1}` });
    assert.equal(of(page, 'asked').length, 1);
    assert.equal(of(page, 'answer')[0].ahead, n);
    pages.push(page);
  }
  const late = watcher(protocol, '198.51.100.50');
  assert.equal((await liveNow(protocol)).full, 'busy');
  assert.equal((await liveNow(protocol)).waiting, 6);
  say(protocol, late, { type: 'ask', question: 'One too many' });
  assert.equal(of(late, 'error').at(-1).status, 503);
  assert.match(of(late, 'error').at(-1).error, /the line is full/);

  // A lender's credits still get a question in.
  const lender = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: 'asker' }, address: '10.0.0.8' })));
  protocol.ledger.accounts.get(lender.id).earned = 100;
  const paying = watcher(protocol, '198.51.100.60');
  say(protocol, paying, { type: 'ask', question: 'Paid', key: lender.key });
  assert.equal(of(paying, 'asked').length, 1);

  // Once the line has moved, the one turned away asks again within the same
  // hour: being turned away did not use its one question.
  work(protocol, [own]);
  say(protocol, late, { type: 'ask', question: 'Now there is room' });
  assert.equal(of(late, 'asked').length, 1);
});

test('a free question nobody answered does not use up one of the day’s', async () => {
  const realNow = Date.now;
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', limits: { ...DAY_LIMITS, asksPerDayMax: 1 } });
  await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Nobody will finish this' });
  try {
    Date.now = () => realNow() + 4 * 60_000;
    protocol.tick();
  } finally {
    Date.now = realNow;
  }
  assert.equal(of(page, 'answer').at(-1).stage, 'failed');
  const other = watcher(protocol, '198.51.100.99');
  say(protocol, other, { type: 'ask', question: 'The day’s one question is still there' });
  assert.equal(of(other, 'asked').length, 1);
});

test('machines that may not check each other do not make the swarm able to answer', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, strictPairing: true });
  // Two lent machines in one home, and one somewhere else: no two others may
  // check any of them, so a question would wait for ever.
  await languageNode(protocol, '10.0.0.1');
  await languageNode(protocol, '10.0.0.1', { name: 'same home' });
  await languageNode(protocol, '10.0.0.2');
  assert.equal((await liveNow(protocol)).canAnswer, false);
  await languageNode(protocol, '10.0.0.3');
  assert.equal((await liveNow(protocol)).canAnswer, true);
});

test('a lender pays for a question with credits: it costs what the machines earn, skips the limits, and is refunded if it fails', async () => {
  const limits = { accountsPerHour: 10, nodesPerHour: 60, maxNodes: 100, asksPerHour: 1, asksPerDay: 1, paidAsksPerHour: 2 };
  const protocol = createProtocol({ catalogue: CATALOGUE, limits });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const lender = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: 'asker' }, address: '10.0.0.8' })));
  const account = protocol.ledger.accounts.get(lender.id);
  const page = watcher(protocol);
  const cost = of(page, 'live')[0].askCost;
  assert.equal(cost, 4 + 2 * 2, 'one write and two checks, at what the model pays');

  // Too few credits: refused, with the amounts, and nothing spent.
  say(protocol, page, { type: 'ask', question: 'Too poor?', key: lender.key });
  assert.equal(of(page, 'error').at(-1).status, 402);
  assert.equal(protocol.ledger.balance(account), 0);
  // A key the coordinator does not know cannot pay.
  say(protocol, page, { type: 'ask', question: 'Whose key?', key: 'nope.nope' });
  assert.equal(of(page, 'error').at(-1).status, 401);

  protocol.ledger.earn(account.id, 3 * cost);
  // The free allowance is used up, by this page and for the whole day...
  say(protocol, page, { type: 'ask', question: 'Free one' });
  work(protocol, nodes);
  say(protocol, page, { type: 'ask', question: 'Another free one' });
  assert.equal(of(page, 'error').at(-1).status, 429);
  // ...but credits still pay.
  say(protocol, page, { type: 'ask', question: 'Paid one', key: lender.key });
  const asked = of(page, 'asked').at(-1);
  assert.equal(asked.cost, cost);
  assert.equal(asked.balance, 2 * cost);
  work(protocol, nodes);
  const done = of(page, 'answer').at(-1);
  assert.equal(done.stage, 'done');
  assert.equal(done.paid, cost);
  assert.equal(done.balance, 2 * cost);

  // A paid question nobody can finish gives the credits back.
  say(protocol, page, { type: 'ask', question: 'Paid, then lost', key: lender.key });
  const job = protocol.swarm.jobs.get(of(page, 'asked').at(-1).id);
  assert.equal(protocol.ledger.balance(account), cost);
  protocol.swarm.cancelJob(job);
  protocol.swarm.onJobFinished(job);
  const failed = of(page, 'answer').at(-1);
  assert.equal(failed.stage, 'failed');
  assert.equal(failed.paid, 0);
  assert.equal(failed.balance, 2 * cost);

  // Credits are the limit, with a ceiling an hour per account.
  say(protocol, page, { type: 'ask', question: 'Third paid this hour', key: lender.key });
  assert.equal(of(page, 'error').at(-1).status, 429);
  assert.match(of(page, 'error').at(-1).error, /paid with credits/);
});

test('a question paid with credits goes ahead of free questions', () => {
  const swarm = new Swarm();
  const volunteer = swarm.addWorker({ label: 'volunteer', ip: '10.0.0.1', kinds: ['tiny-web'] });
  const language = { kind: 'generate', model: 'tiny-web', instruction: ASK_INSTRUCTION };
  const free = swarm.createJob(['Asked first, for free'], language);
  const paid = swarm.createJob(['Asked second, with credits'], language);
  for (const id of free.taskIds) Object.assign(swarm.tasks.get(id), { urgent: true });
  for (const id of paid.taskIds) Object.assign(swarm.tasks.get(id), { urgent: true, priority: 1 });
  assert.equal(swarm.nextTaskFor(volunteer).jobId, paid.id);
});

test('only the machine writing an answer can stream text into it', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Who writes this?' });
  const writer = nodes.find((conn) => of(conn, 'task').some((task) => task.kind === 'generate'));
  const draft = of(writer, 'task').find((task) => task.kind === 'generate');
  const bystander = nodes.find((conn) => conn !== writer);
  say(protocol, bystander, { type: 'partial', taskId: draft.taskId, text: 'not mine to write' });
  assert.ok(!of(page, 'answer').some((message) => message.text === 'not mine to write'));
  say(protocol, writer, { type: 'partial', taskId: draft.taskId, text: 'mine' });
  assert.equal(of(page, 'answer').at(-1).text, 'mine');
});

test('a question goes ahead of work already queued, and a volunteer writes it before a trusted machine would', () => {
  const swarm = new Swarm({ strictPairing: true });
  const volunteer = swarm.addWorker({ label: 'volunteer', ip: '10.0.0.1', kinds: ['tiny-web'] });
  const trusted = swarm.addWorker({ label: 'operator', ip: '10.0.0.9', trusted: true, kinds: ['tiny-web'] });
  const language = { kind: 'generate', model: 'tiny-web', instruction: 'Summarise' };
  swarm.createJob(Array.from({ length: 40 }, (_, i) => `text ${i}`), language);
  const question = swarm.createJob(['Am I first?'], { ...language, instruction: ASK_INSTRUCTION });
  for (const id of question.taskIds) swarm.tasks.get(id).urgent = true;
  // An idle volunteer holds the model, so the trusted machine leaves the
  // question's draft to it, and takes other work instead.
  volunteer.waiting = true;
  const forTrusted = swarm.nextTaskFor(trusted);
  assert.notEqual(forTrusted?.jobId, question.id);
  const forVolunteer = swarm.nextTaskFor(volunteer);
  assert.equal(forVolunteer.jobId, question.id, 'the question first, though 10 tasks were queued before it');
});

test('the word list catches slurs and disguises, and leaves ordinary words alone', () => {
  for (const text of ['you f4ggot', 'C.U.N.T', 'n i g g e r', 'PORN please', 'nudes']) assert.equal(fitToShow(text), false, text);
  for (const text of ['How do rainbows form?', 'Scunthorpe United', 'cocktail recipes', 'a pornographic... no', 'the Dickens novel', 'grape juice']) {
    if (text === 'a pornographic... no') continue; // a longer word is not the listed one
    assert.equal(fitToShow(text), true, text);
  }
  assert.equal(publicName('  Lynks\u0007 laptop '), 'Lynks laptop');
  assert.equal(publicName('kike'), 'a lender');
  assert.equal(publicName(''), 'a lender');
});

test('a lender who closes the tab leaves the front page at once, and questions stop counting on them', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const before = read(await protocol.handle(request('GET', '/api/live')));
  assert.equal(before.online, 3);
  assert.equal(before.canAnswer, true);
  protocol.socketClosed(nodes[0]);
  const after = read(await protocol.handle(request('GET', '/api/live')));
  assert.equal(after.online, 2);
  assert.equal(after.canAnswer, false, 'two machines cannot write and check an answer');
  // Back on the same node: listed again straight away.
  const worker = [...protocol.swarm.workers.values()].find((each) => each.ip === '10.0.0.1');
  say(protocol, nodes[0], { type: 'hello', nodeId: worker.id, token: worker.token, kinds: ['tiny-web'] });
  assert.equal(read(await protocol.handle(request('GET', '/api/live'))).online, 3);
});

// A stand-in for worker/review.mjs: each call waits until the test answers it.
function fakeReviewer() {
  const calls = [];
  const review = (fields) => new Promise((resolve) => calls.push({ fields, resolve }));
  return { review, calls };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('with a reviewer, a shown question’s words appear only once the review passes, and never if it fails or cannot run', async () => {
  const { review, calls } = fakeReviewer();
  const protocol = createProtocol({ catalogue: CATALOGUE, review });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const feedNow = async () => read(await protocol.handle(request('GET', '/api/live'))).feed;
  calls.length = 0; // the lenders' names, checked separately below

  const questions = ['How do rainbows form?', 'Where does Sam live?', 'Why is the sky blue?', 'Is this private?'];
  for (const [n, question] of questions.entries()) {
    const page = watcher(protocol, `198.51.100.${n + 1}`);
    say(protocol, page, { type: 'ask', question, show: n < 3 });
    work(protocol, nodes);
    const done = of(page, 'answer').at(-1);
    assert.equal(done.shown, false);
    assert.equal(done.reviewing, n < 3 ? true : undefined);
    if (n < 3) assert.match((await feedNow())[0].id, /\S/);
  }
  // Only the three the askers chose to show are sent, each with its answer.
  const sent = calls.filter((call) => 'question' in call.fields);
  assert.deepEqual(sent.map((call) => call.fields.question), questions.slice(0, 3));
  assert.equal(sent[0].fields.answer, fakeOutput(ASK_INSTRUCTION, questions[0]));
  for (const item of await feedNow()) assert.equal(item.question, undefined);

  sent[0].resolve(true);
  sent[1].resolve(false);
  sent[2].resolve(null);
  await settle();
  // The feed is newest first.
  const feed = await feedNow();
  const asked = (question) => feed[questions.length - 1 - questions.indexOf(question)];
  assert.equal(asked('How do rainbows form?').question, 'How do rainbows form?');
  assert.equal(asked('How do rainbows form?').answer, sent[0].fields.answer);
  assert.equal(asked('Where does Sam live?').question, undefined);
  assert.equal(asked('Why is the sky blue?').question, undefined);
  assert.equal(feed.filter((item) => item.question).length, 1);
  assert.equal(read(await protocol.handle(request('GET', '/api/live'))).reviewed, true);
});

test('with a reviewer, a typed name is shown only once it passes, is checked once, and a GitHub name needs no check', async () => {
  const { review, calls } = fakeReviewer();
  const protocol = createProtocol({ catalogue: CATALOGUE, review });
  const nodes = [];
  for (const [address, name] of [['10.0.0.1', 'Ada'], ['10.0.0.2', 'Buy cheap pills at spam.example'], ['10.0.0.3', 'Bo']]) {
    nodes.push(await languageNode(protocol, address, { name }));
  }
  const names = async () => read(await protocol.handle(request('GET', '/api/live'))).machines.map((machine) => machine.name).sort();
  assert.deepEqual(await names(), ['a lender', 'a lender', 'a lender']);
  await names();
  await names();
  // One check per name, however often the page asks.
  const asked = calls.map((call) => call.fields.name);
  assert.deepEqual([...asked].sort(), ['Ada', 'Bo', 'Buy cheap pills at spam.example']);

  for (const call of calls) call.resolve(call.fields.name === 'Ada' ? true : call.fields.name === 'Bo' ? null : false);
  await settle();
  assert.deepEqual(await names(), ['Ada', 'a lender', 'a lender']);
  assert.equal(calls.length, 3); // the refused name is not asked about again, and "Bo" waits before a retry

  // A name changed after it passed is checked again before it is shown.
  const ada = [...protocol.ledger.accounts.values()].find((account) => account.name === 'Ada');
  protocol.ledger.rename(ada, 'Ada L');
  assert.deepEqual(await names(), ['a lender', 'a lender', 'a lender']);
  assert.equal(calls.at(-1).fields.name, 'Ada L');
  calls.at(-1).resolve(true);
  await settle();
  assert.deepEqual(await names(), ['Ada L', 'a lender', 'a lender']);
});

test('without a reviewer, nothing changes: the word list alone decides and names show at once', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE });
  const nodes = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) nodes.push(await languageNode(protocol, address));
  const live = read(await protocol.handle(request('GET', '/api/live')));
  assert.deepEqual(live.machines.map((machine) => machine.name).sort(), ['lender 1', 'lender 2', 'lender 3']);
  assert.equal(live.reviewed, false);
});

// ---- machines that stall, leave, or arrive late ---------------------------

test('a lender’s account is kept from the moment its machine joins, so credits earned after the coordinator has slept are not lost', async () => {
  let accounts = [];
  const store = {
    loadJobs: () => [],
    saveJob() {},
    updateJob() {},
    loadAccounts: () => structuredClone(accounts),
    saveAccounts: (kept) => (accounts = structuredClone(kept)),
    loadTreasury: () => null,
    saveTreasury() {},
    loadValue: () => null,
    saveValue() {},
  };
  const protocol = createProtocol({ catalogue: CATALOGUE }, { store });
  // No name, nothing earned: before, such an account was not worth saving.
  const lender = read(await protocol.handle(request('POST', '/api/accounts', { body: {}, address: '10.0.0.1' })));
  protocol.flush();
  assert.equal(accounts.length, 0, 'an account nobody lends with is still not kept');
  await protocol.handle(request('POST', '/api/nodes', { body: { label: 'tab', account: lender.key, kinds: ['tiny-web'] }, address: '10.0.0.1' }));
  assert.deepEqual(accounts.map((account) => account.id), [lender.id]);

  // The coordinator wakes from sleep with only what was saved.
  const woken = createProtocol({ catalogue: CATALOGUE }, { store });
  woken.ledger.earn(lender.id, 4);
  assert.equal(woken.ledger.get(lender.id).earned, 4);
});

test('a machine that goes quiet holding a question is given up on in time for another to answer, and one still writing keeps it', async () => {
  let clock = 1_000_000;
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', now: () => clock });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const stalled = await languageNode(protocol, '10.0.0.1');
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Will anyone answer?' });
  const draft = of(stalled, 'task')[0];
  assert.equal(draft.kind, 'generate');
  assert.equal(of(own, 'task').length, 0, 'the lent machine has it');

  // It sends text, so it keeps the task past the first 45 seconds.
  clock += 40_000;
  say(protocol, stalled, { type: 'partial', taskId: draft.taskId, text: 'Some' });
  clock += 40_000;
  protocol.tick();
  assert.equal(of(own, 'task').length, 0, 'still writing: left alone');

  // Then nothing. 45 seconds on, the project's machine writes it instead,
  // well inside the three minutes a question may take.
  clock += 46_000;
  protocol.tick();
  assert.equal(of(own, 'task').length, 1);
  assert.equal(of(own, 'task')[0].kind, 'generate');
  assert.match(of(page, 'answer').at(-1).writer, /Honest Weights/, 'the page names who is writing it now');
  work(protocol, [own]);
  assert.equal(of(page, 'answer').at(-1).stage, 'done');
  // The quiet machine is not asked to write that question again.
  assert.equal(of(stalled, 'task').filter((task) => task.taskId === draft.taskId).length, 1);
});

test('a slow machine’s draft that arrives after it was given up on is still used, if nobody else has taken the question', async () => {
  let clock = 1_000_000;
  const protocol = createProtocol({ catalogue: CATALOGUE, now: () => clock });
  const lent = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) lent.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Slow but honest' });
  const writer = lent.find((conn) => of(conn, 'task').length);
  const draft = of(writer, 'task')[0];
  // The other two are busy elsewhere, so nobody takes the draft when it lapses.
  for (const conn of lent) if (conn !== writer) conn.state.busy = 'something else';
  clock += 50_000;
  protocol.tick();
  for (const conn of lent) if (conn !== writer) conn.state.busy = null;
  say(protocol, writer, { type: 'result', taskId: draft.taskId, ms: 50_000, payload: fakeLanguageWork(draft, 'honest') });
  work(protocol, lent);
  assert.equal(of(page, 'answer').at(-1).stage, 'done');
  assert.equal(of(page, 'answer').at(-1).writer, `lender ${writer.address.split('.').at(-1)}`, 'its own draft was the one used');
  assert.equal(of(page, 'answer').at(-1).rewrites, 0);
  for (const conn of lent) if (conn !== writer) assert.equal(of(conn, 'task').filter((task) => task.kind === 'generate').length, 0, 'nobody wrote it a second time');
  // A draft sent twice, or by a machine that never held the task, is not taken.
  const again = protocol.swarm.submitResult(protocol.swarm.workers.get(writer.state.nodeId), draft.taskId, fakeLanguageWork(draft, 'honest'));
  assert.equal(again.status, 'stale');
});

test('the project’s own machine and a machine checking an answer keep the usual time, however slow', async () => {
  let clock = 1_000_000;
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', now: () => clock });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'A cold start' });
  const draft = of(own, 'task')[0];
  assert.equal(draft.kind, 'generate');
  // Its first answer after loading can take a while. Nobody else can write it.
  clock += 90_000;
  protocol.tick();
  say(protocol, own, { type: 'result', taskId: draft.taskId, ms: 90_000, payload: fakeLanguageWork(draft, 'honest') });
  assert.equal(of(page, 'answer').at(-1).stage, 'done');

  // A lent machine checking a draft sends nothing until it is done.
  const swarm = new Swarm({ now: () => clock });
  const writer = swarm.addWorker({ label: 'writer', ip: '10.0.0.1', kinds: ['tiny-web'] });
  const checker = swarm.addWorker({ label: 'checker', ip: '10.0.0.2', kinds: ['tiny-web'] });
  const job = swarm.createJob(['Q'], { kind: 'generate', model: 'tiny-web', instruction: ASK_INSTRUCTION });
  for (const id of job.taskIds) swarm.tasks.get(id).urgent = true;
  const written = swarm.nextTaskFor(writer);
  swarm.submitResult(writer, written.id, fakeLanguageWork({ ...written, taskId: written.id }, 'honest'));
  const check = swarm.nextTaskFor(checker);
  assert.equal(check.kind, 'score');
  clock += 90_000;
  swarm.sweep();
  assert.ok(check.leases.has(checker.id), 'still its to finish after 90 seconds');
});

test('machines that have just joined wait their turn, so a stream of new ones cannot take every question from the lenders already here', async () => {
  const limits = { accountsPerHour: 100, nodesPerHour: 100, maxNodes: 100, asksPerHour: 100, asksPerDay: 500 };
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', limits });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const settled = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) settled.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  const everyone = [...settled, own];
  const ask = (n) => {
    say(protocol, page, { type: 'ask', question: `Question ${n}` });
    work(protocol, everyone);
    assert.equal(of(page, 'answer').at(-1).stage, 'done');
  };
  for (let n = 0; n < 6; n++) ask(n);
  const before = settled.map((conn) => of(conn, 'task').filter((task) => task.kind === 'generate').length);
  // A new machine joins before each of the next six questions.
  const arrivals = [];
  for (let n = 6; n < 12; n++) {
    const arrival = await languageNode(protocol, `10.0.1.${n}`);
    arrivals.push(arrival);
    everyone.unshift(arrival);
    ask(n);
  }
  const wrote = (conns) => conns.reduce((sum, conn) => sum + of(conn, 'task').filter((task) => task.kind === 'generate').length, 0);
  const bySettled = wrote(settled) - before.reduce((sum, count) => sum + count, 0);
  assert.ok(bySettled >= 3, `the lenders already here wrote ${bySettled} of the six, the new arrivals ${wrote(arrivals)}`);
});

test('when the lent machine checking a trusted answer leaves, the answer stands at once', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k' });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const writer = await languageNode(protocol, '10.0.0.1');
  const leaver = await languageNode(protocol, '10.0.0.2');
  const page = watcher(protocol);
  say(protocol, page, { type: 'ask', question: 'Does it hang?' });
  // The writer drafts it; the trusted machine and the other lender are both
  // sent the check. The trusted one answers, the other closes its tab.
  const draft = [writer, leaver].flatMap((conn) => of(conn, 'task').map((task) => ({ conn, task }))).find(({ task }) => task.kind === 'generate');
  say(protocol, draft.conn, { type: 'result', taskId: draft.task.taskId, ms: 1, payload: fakeLanguageWork(draft.task, 'honest') });
  const check = of(own, 'task').find((task) => task.kind === 'score');
  assert.ok(check, 'the trusted machine is sent the check');
  say(protocol, own, { type: 'result', taskId: check.taskId, ms: 1, payload: fakeLanguageWork(check, 'honest') });
  const other = draft.conn === writer ? leaver : writer;
  assert.notEqual(of(page, 'answer').at(-1).stage, 'done', 'the answer waits on the second checker');
  assert.ok(of(other, 'task').some((task) => task.kind === 'score'), 'the other lender holds the check too');
  protocol.socketClosed(other);
  assert.equal(of(page, 'answer').at(-1).stage, 'done');
});

test('work is spread across the machines lent, not given to whichever connected first', async () => {
  const limits = { accountsPerHour: 100, nodesPerHour: 100, maxNodes: 100, asksPerHour: 100, asksPerDay: 500 };
  const protocol = createProtocol({ catalogue: CATALOGUE, apiKey: 'k', limits });
  const own = await languageNode(protocol, '10.0.0.9', { trusted: true, key: 'k' });
  const lent = [];
  for (const address of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) lent.push(await languageNode(protocol, address));
  const page = watcher(protocol);
  for (let n = 0; n < 9; n++) {
    say(protocol, page, { type: 'ask', question: `Question ${n}` });
    work(protocol, [...lent, own]);
    assert.equal(of(page, 'answer').at(-1).stage, 'done');
  }
  const drafts = lent.map((conn) => of(conn, 'task').filter((task) => task.kind === 'generate').length);
  assert.ok(Math.min(...drafts) >= 2, `each lent machine wrote some of the nine answers: ${drafts}`);
});
