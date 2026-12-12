// The swarm as the front page shows it, live: which machines are lent right
// now, a question box, and a feed of answers just checked.
//
// Pages watch over the same WebSocket that nodes use. A page says
//   { type: 'watch' }                       -> { type: 'live', ... } now, and again whenever it changes
//   { type: 'ask', question, show }         -> { type: 'asked', id, model }
//   { type: 'ask', question, show, key }    the same, paid with a lender's credits:
//                                           -> { type: 'asked', id, model, cost, balance }
// and is then sent { type: 'answer', id, stage, ... } as the answer moves along:
//   waiting    queued; no machine has taken it yet
//   writing    a machine is writing it; `text` is what it has written so far, unchecked
//   checking   the draft is written; other machines are scoring it against the model
//   rewriting  the checkers found the draft was not what the model writes; another machine starts again
//   done       checked (`checkers` names who), or written by a trusted machine (`trusted`)
//   failed     nothing could be checked in time
//
// A question is a language job of one text. It goes ahead of other work, and
// it is never saved, listed or served by the API: only the asker is told the
// answer.
//
// Anyone may ask a few questions an hour for free. A lender may instead pay
// for a question with the credits their computer earned. It then costs what
// the machines that write and check it are paid, so credits buy back the same
// work they were earned for. It goes ahead of free questions, and neither the
// hourly limit nor the daily cap applies; the credits come back if it cannot
// be answered. The feed shows that it was answered, by whom and how fast, and shows
// the question and answer only if the asker ticked "show" and both are fit to
// show (lib/moderation.mjs). The machines that write and check it can read it,
// as with every job, and the page says so.

import { SwarmError } from './swarm.mjs';
import { fitToShow, publicName } from './moderation.mjs';
import { displayName } from './ledger.mjs';
import { NAME } from '../brand/name.mjs';

// The instruction the swarm's browser model was measured with (the
// "qwen3.5-2b-q4-web-1" test on the measuring page), so the limits fit it.
export const ASK_INSTRUCTION = 'Answer the question clearly and briefly.';
export const ASK_MAX_LENGTH = 500;
const ASK_TOKENS = 192;
const ASK_TIMEOUT_MS = 3 * 60_000;
// How many questions may be open at once for each machine that holds the
// model. Past that, the last one in line would run out of time before a
// machine reached it, so the page says the swarm is busy instead of taking
// a question it cannot answer.
const WAITING_PER_MACHINE = 6;
const FEED_SIZE = 20;
const BROADCAST_EVERY_MS = 1000;
const MAX_MACHINES_SHOWN = 60;
const PARTIAL_MAX = 4000;

const clean = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();

export function createLive({
  swarm,
  ledger,
  catalogue,
  store,
  limits,
  capable,
  allow,
  price,
  review = null,
  nameFor = (account, fallback) => publicName(displayName(account), fallback),
}) {
  const viewers = new Set();
  const asks = new Map(); // job id -> what is known about one question in flight
  let feed = store?.loadValue?.('feed') ?? [];
  let answered = store?.loadValue?.('answered') ?? 0;
  let today = store?.loadValue?.('asked-today') ?? { date: '', count: 0 };
  // Paid questions not finished yet, saved so that one cut off by a restart
  // (questions themselves live only in memory) is given back on waking.
  const openPaid = new Map(Object.entries(store?.loadValue?.('paid-asks-open') ?? {}));
  const saveOpenPaid = () => store?.saveValue?.('paid-asks-open', Object.fromEntries(openPaid));
  if (openPaid.size) {
    for (const { accountId, cost, fromPaid } of openPaid.values()) ledger.refund(accountId, cost, fromPaid);
    openPaid.clear();
    saveOpenPaid();
    ledger.flush();
  }
  let lastSent = '';
  let lastSentAt = 0;
  let later = null;
  let reviewing = 0; // questions and answers waiting for a second look before they are shown

  // The name shown beside a machine: @username if its lender signed in with
  // GitHub, or the name they typed, unless that is not fit to show. A node's
  // own label is never shown: anyone can set it, and it is often the name of
  // someone's computer. The project's own machines go by the project's name.
  function nameOf(worker) {
    if (!worker) return 'a lender';
    const account = worker.accountId ? ledger.get(worker.accountId) : null;
    return nameFor(account, worker.trusted ? NAME : 'a lender');
  }

  // Can the swarm write an answer and check it right now? It needs a trusted
  // machine with a model, or a writer and enough others that may check it:
  // machines that may not vouch for each other count once (`apart`).
  function answerable() {
    return catalogue.bySize.find((model) => {
      const { nodes, trusted, apart = nodes } = capable(model);
      return trusted >= 1 || apart >= swarm.opts.replication + 1;
    });
  }

  // How many questions may be open at once: a few for each machine that
  // holds the model.
  const room = (model) => Math.max(1, capable(model).nodes) * WAITING_PER_MACHINE;

  function day() {
    const date = new Date().toISOString().slice(0, 10);
    if (today.date !== date) today = { date, count: 0 };
    return today;
  }

  // Past the daily number of free questions the project's own machine takes
  // no more of them, but a lent machine with nothing to do still may: lending
  // is what makes room. `ceiling` bounds what a day can cost the coordinator.
  const ceiling = () => limits.asksPerDayMax ?? limits.asksPerDay * 10;
  const overToday = () => day().count >= limits.asksPerDay;

  // Why a free question would be turned away right now, for the page to say
  // before anyone types one: 'busy' (the line is full) or 'today' (the day's
  // free questions are used and no lent machine is there to take more).
  function full(model) {
    if (!model) return null;
    if (asks.size >= room(model)) return 'busy';
    if (overToday() && (today.count >= ceiling() || (capable(model).volunteers ?? 0) === 0)) return 'today';
    return null;
  }

  function summary() {
    const machines = [];
    for (const worker of swarm.workers.values()) {
      if (worker.banned || !swarm.isOnline(worker)) continue;
      const models = [...worker.kinds].filter((kind) => kind !== 'embed').map((id) => catalogue.get(id)?.name).filter(Boolean);
      machines.push({ name: nameOf(worker), trusted: worker.trusted, writes: models.length > 0, busy: worker.taskId !== null });
    }
    machines.sort((a, b) => b.trusted - a.trusted || b.writes - a.writes || a.name.localeCompare(b.name));
    const model = answerable();
    return {
      type: 'live',
      online: machines.length,
      machines: machines.slice(0, MAX_MACHINES_SHOWN),
      canAnswer: Boolean(model),
      full: full(model),
      waiting: asks.size,
      model: model?.name ?? null,
      askCost: model ? price(model) : null, // credits, for a lender who pays with them
      answered,
      feed,
      reviewed: Boolean(review), // shown questions get a second look first
    };
  }

  // Send the summary to every page watching, if it changed, at most once a second.
  function broadcast() {
    if (!viewers.size) return;
    const since = Date.now() - lastSentAt;
    // A clock that stepped backwards (since < 0) does not hold the page up.
    if (since >= 0 && since < BROADCAST_EVERY_MS) {
      later ??= setTimeout(() => {
        later = null;
        send();
      }, BROADCAST_EVERY_MS - since);
      return;
    }
    send();
  }

  function send() {
    if (!viewers.size) return;
    const message = summary();
    const text = JSON.stringify(message);
    if (text === lastSent) return;
    lastSent = text;
    lastSentAt = Date.now();
    for (const conn of viewers) conn.send(message);
  }

  function tell(entry, fields) {
    entry.conn.send({ type: 'answer', id: entry.id, ...fields });
  }

  function watch(conn) {
    conn.state = { role: 'viewer' };
    conn.save();
    viewers.add(conn);
    conn.send(summary());
  }

  // The account paying for a question, if the page sent a lender's key.
  function payer(key) {
    if (key === undefined || key === null || key === '') return null;
    try {
      return ledger.auth(String(key));
    } catch {
      throw new SwarmError(401, 'This browser\'s lending key was not recognised, so its credits cannot pay. Ask without them.');
    }
  }

  function ask(conn, message) {
    if (conn.state.role !== 'viewer') throw new SwarmError(400, 'say { "type": "watch" } first');
    const question = clean(typeof message.question === 'string' ? message.question : '');
    if (!question) throw new SwarmError(400, 'Type a question first.');
    if (question.length > ASK_MAX_LENGTH) throw new SwarmError(413, `A question may be at most ${ASK_MAX_LENGTH} characters.`);
    if (conn.state.asking && asks.has(conn.state.asking)) throw new SwarmError(409, 'Your last question is still being answered.');
    const model = answerable();
    if (!model) {
      throw new SwarmError(503, 'Not enough machines are lending right now to write an answer and check it. Try again later, or lend yours.');
    }
    const account = payer(message.key);
    const cost = account ? price(model) : 0;
    if (account) {
      ledger.check(account, cost); // throws with the amounts
      // Credits are the limit here, with a ceiling so that one account cannot
      // take every machine for an hour.
      allow({ address: `account ${account.id}` }, 'questions paid with credits', limits.paidAsksPerHour ?? 30);
    } else {
      // Turned away before it counts against the asker's hour.
      if (asks.size >= room(model)) {
        throw new SwarmError(503, 'Every lent computer is busy and the line is full. Try again in a minute, or lend yours: a lender\'s questions go first.');
      }
      if (overToday()) {
        const { volunteers = 0, idleVolunteers = 0 } = capable(model);
        if (today.count >= ceiling() || volunteers === 0) {
          throw new SwarmError(429, 'The swarm has answered as many free questions as it can for today. Lend your computer and it opens again: a lent machine takes questions past the daily number.');
        }
        if (idleVolunteers === 0) {
          throw new SwarmError(503, 'Today\'s free questions are used, and past that only a lent computer with nothing to do takes one. None is free this second: try again shortly, or lend yours.');
        }
      }
      allow({ address: conn.address, local: conn.local }, 'questions', limits.asksPerHour);
    }
    const job = swarm.createJob([question], {
      kind: 'generate',
      name: 'a question',
      instruction: ASK_INSTRUCTION,
      maxNewTokens: ASK_TOKENS,
      model: model.id,
      credits: model.credits,
      marginTolerance: model.marginTolerance,
      marginBan: model.marginBan,
      scoreTolerance: model.scoreTolerance,
      rivalAgreement: model.rivalAgreement,
      unlisted: true,
    });
    job.ask = true;
    for (const id of job.taskIds) Object.assign(swarm.tasks.get(id), { urgent: true, stream: true, priority: account ? 1 : 0 });
    let fromPaid = 0;
    if (account) {
      fromPaid = ledger.spend(account, cost);
      ledger.flush();
    } else {
      today.count += 1;
      store?.saveValue?.('asked-today', today);
    }
    const paid = account ? { accountId: account.id, cost, fromPaid } : null;
    if (paid) {
      openPaid.set(job.id, paid);
      saveOpenPaid();
    }
    const entry = { id: job.id, conn, question, show: message.show === true, createdAt: Date.now(), model, stage: 'waiting', writer: null, paid, day: today.date };
    asks.set(job.id, entry);
    conn.state.asking = job.id;
    conn.send({ type: 'asked', id: job.id, model: model.name, ...(paid ? { cost, balance: ledger.balance(account) } : {}) });
    tell(entry, { stage: 'waiting', ahead: asks.size - 1 });
    broadcast(); // the line just grew
    return job;
  }

  // A task of a question was handed to a machine.
  function sent(task, worker) {
    const entry = asks.get(task.jobId);
    if (!entry) return;
    // Also when the draft passes to another machine after the first went quiet.
    if (task.kind === 'generate' && (entry.stage !== 'writing' || entry.writerId !== worker.id)) {
      entry.stage = 'writing';
      entry.writerId = worker.id;
      entry.writer = nameOf(worker);
      entry.writerTrusted = worker.trusted;
      tell(entry, { stage: 'writing', writer: entry.writer, trusted: worker.trusted, text: '' });
    } else if (task.kind === 'score' && entry.stage === 'checking') {
      entry.checking = [...new Set([...(entry.checking ?? []), nameOf(worker)])];
      tell(entry, { stage: 'checking', writer: entry.writer, checking: entry.checking, text: entry.draft });
    }
  }

  // The writer sends what it has written so far. Only the machine holding the
  // writing task may, and only while it is writing. It is shown as unchecked.
  function partial(worker, message) {
    const task = swarm.tasks.get(String(message.taskId ?? ''));
    if (!task || task.kind !== 'generate' || !task.leases.has(worker.id)) return;
    const entry = asks.get(task.jobId);
    if (!entry || entry.stage !== 'writing' || typeof message.text !== 'string') return;
    tell(entry, { stage: 'writing', writer: entry.writer, trusted: entry.writerTrusted, text: message.text.slice(0, PARTIAL_MAX) });
  }

  function draft(task, writer, result) {
    const entry = asks.get(task.jobId);
    if (!entry) return;
    entry.stage = 'checking';
    entry.writer = nameOf(writer);
    entry.writerTrusted = writer.trusted;
    entry.draft = String(result.texts?.[0] ?? '').slice(0, PARTIAL_MAX);
    entry.checking = [];
    if (!writer.trusted) tell(entry, { stage: 'checking', writer: entry.writer, checking: [], text: entry.draft });
  }

  function redraft(task) {
    const entry = asks.get(task.jobId);
    if (!entry) return;
    entry.rewrites = (entry.rewrites ?? 0) + 1;
    entry.stage = 'rewriting';
    tell(entry, { stage: 'rewriting', turnedDown: entry.writer });
    entry.writer = null;
    entry.draft = '';
  }

  function remember(item) {
    feed = [item, ...feed].slice(0, FEED_SIZE);
    store?.saveValue?.('feed', feed);
    if (item.status !== 'failed') {
      answered += 1;
      store?.saveValue?.('answered', answered);
    }
    broadcast();
  }

  function finish(entry, job, reason) {
    asks.delete(entry.id);
    if (entry.conn.state.asking === entry.id) entry.conn.state.asking = null;
    const seconds = Math.round((Date.now() - entry.createdAt) / 100) / 10;
    const complete = job.status === 'complete';
    const task = swarm.tasks.get(job.taskIds[0]);
    const scoring = task?.scoreTaskId ? swarm.tasks.get(task.scoreTaskId) : null;
    const checkers = complete && !entry.writerTrusted ? (scoring?.verifiedBy ?? []).map((id) => nameOf(swarm.workers.get(id))) : [];
    const text = complete ? String(swarm.jobOutputs(job)[0] ?? '') : null;
    const status = !complete ? 'failed' : entry.writerTrusted ? 'trusted' : 'checked';
    // Nothing usable came back, so it costs nothing.
    if (!complete && entry.paid) {
      ledger.refund(entry.paid.accountId, entry.paid.cost, entry.paid.fromPaid);
      ledger.flush();
    }
    if (openPaid.delete(entry.id)) saveOpenPaid();
    // A free question nobody answered does not use up one of the day's.
    if (!complete && !entry.paid && entry.day === today.date && today.count > 0) {
      today.count -= 1;
      store?.saveValue?.('asked-today', today);
    }
    const account = entry.paid ? ledger.get(entry.paid.accountId) : null;
    const fit = Boolean(entry.show && complete && fitToShow(entry.question) && fitToShow(text));
    // With a reviewer, it goes into the feed without its words, and they are
    // added once the review passes.
    const shown = fit && !review;
    tell(entry, {
      stage: complete ? 'done' : 'failed',
      text,
      writer: entry.writer,
      trusted: entry.writerTrusted === true,
      checkers,
      seconds,
      rewrites: entry.rewrites ?? 0,
      shown,
      ...(fit && review ? { reviewing: true } : {}),
      ...(entry.show && complete && !fit ? { notShown: 'It contains words this page does not show, so it was not added to the public feed.' } : {}),
      ...(reason ? { reason } : {}),
      ...(account ? { paid: complete ? entry.paid.cost : 0, balance: ledger.balance(account) } : {}),
    });
    remember({
      id: job.id,
      at: Date.now(),
      status,
      seconds,
      model: entry.model.name,
      writer: complete ? entry.writer : null,
      checkers,
      rewrites: entry.rewrites ?? 0,
      ...(shown ? { question: entry.question, answer: text } : {}),
    });
    if (fit && review) showOnceReviewed(job.id, entry.question, text);
  }

  // Add the words to a feed item once the reviewer says they may be shown. If
  // it says no, or cannot say, they never are.
  function showOnceReviewed(id, question, answer) {
    reviewing += 1;
    Promise.resolve()
      .then(() => review({ question, answer }))
      .catch(() => null)
      .then((verdict) => {
        reviewing -= 1;
        const item = verdict === true ? feed.find((each) => each.id === id) : null;
        if (!item || item.hidden) return;
        item.question = question;
        item.answer = answer;
        store?.saveValue?.('feed', feed);
        lastSent = '';
        broadcast();
      });
  }

  function jobFinished(job) {
    const entry = job.ask ? asks.get(job.id) : null;
    if (entry) finish(entry, job, job.status === 'complete' ? null : 'The machines could not agree on an answer.');
  }

  // Once a second while anything is open: give up on questions nobody could
  // finish, and tell pages what changed.
  function tick() {
    const now = Date.now();
    for (const entry of [...asks.values()]) {
      if (now - entry.createdAt < ASK_TIMEOUT_MS) continue;
      const job = swarm.jobs.get(entry.id);
      if (!job) continue;
      swarm.cancelJob(job);
      finish(entry, job, 'No machine finished it in time.');
    }
    broadcast();
  }

  // The operator takes a question and answer off the public feed. The fact
  // that it was answered stays.
  function hide(id) {
    const item = feed.find((each) => each.id === id);
    if (!item) throw new SwarmError(404, 'no such answer in the feed');
    delete item.question;
    delete item.answer;
    item.hidden = true;
    store?.saveValue?.('feed', feed);
    lastSent = '';
    broadcast();
    return item;
  }

  return {
    watch,
    ask,
    sent,
    partial,
    draft,
    redraft,
    jobFinished,
    tick,
    hide,
    summary,
    changed: broadcast,
    isViewer: (conn) => conn.state?.role === 'viewer',
    closed: (conn) => viewers.delete(conn),
    restore: (conn) => conn.state?.role === 'viewer' && viewers.add(conn),
    busy: () => asks.size > 0 || later !== null || reviewing > 0,
  };
}
