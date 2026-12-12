// The live swarm on the front page: who is lending right now, the question
// box, and the answers just checked.
//
// One WebSocket to the coordinator carries all of it. On a hosted coordinator
// each request counts against a daily allowance, and messages over an open
// socket do not, so the page never polls. The messages are described in
// lib/live.mjs.

import { socketUrl } from './api.js';
import { setProse } from './prose.js';
import { savedKey, fetchAccount } from './account.js';
import { shareText } from './share.js';

const $ = (id) => document.getElementById(id);
const PING_EVERY_MS = 30_000;
const SILENT_FOR_MS = 120_000;
// A tab left in the background gives its line back after this long, so the
// coordinator's limited number of lines goes to people who are looking. It
// connects again the moment the tab is looked at.
const HIDDEN_FOR_MS = 60_000;
const SLOWEST_RETRY_MS = 120_000;
const SITE = 'https://honestweights.github.io/honest-weights/';

const state = {
  ws: null,
  backoff: 1000,
  live: null,
  asking: null, // the id of this page's question while it is being answered
  question: '',
  heardAt: 0,
  key: savedKey(), // set if this browser has lent: its credits can pay for questions
  balance: null,
  paying: false, // whether the question in flight is paid with credits
  retry: null, // the timer for the next try at connecting
  resting: null, // the timer that closes the line of a tab left in the background
  share: null, // what the Share button would send, once an answer is done
};

// ---- small helpers ---------------------------------------------------------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// A lender who signed in with GitHub is shown as @username, linked to their
// profile. The coordinator only ever puts "@" before a proved username.
const GITHUB_NAME = /^@([A-Za-z0-9-]{1,39})$/;

function who(name) {
  const login = GITHUB_NAME.exec(name)?.[1];
  if (!login) return document.createTextNode(name);
  const link = el('a', 'who-link', name);
  link.href = `https://github.com/${login}`;
  link.rel = 'noopener noreferrer';
  return link;
}

// "a, b and c", with each name as who() sets it out.
function whoList(list) {
  return list.flatMap((name, i) => [i === 0 ? '' : i === list.length - 1 ? ' and ' : ', ', who(name)]).filter((part) => part !== '');
}

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const names = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

function ago(at) {
  const seconds = Math.max(0, (Date.now() - at) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// ---- the connection --------------------------------------------------------

function connect() {
  clearTimeout(state.retry);
  state.retry = null;
  if (state.ws) return;
  // Nobody is looking and nothing is being answered: wait until someone is.
  if (document.hidden && !state.asking) return;
  let ws;
  try {
    ws = new WebSocket(socketUrl('api/nodes/socket'));
  } catch {
    return offline();
  }
  state.ws = ws;
  ws.addEventListener('open', () => {
    state.backoff = 1000;
    state.heardAt = Date.now();
    ws.send(JSON.stringify({ type: 'watch' }));
  });
  ws.addEventListener('message', ({ data }) => {
    state.heardAt = Date.now();
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message.type === 'live') showLive(message);
    else if (message.type === 'asked') {
      state.asking = message.id;
      if (message.balance !== undefined) setBalance(message.balance);
    }
    else if (message.type === 'answer' && message.id === state.asking) showAnswer(message);
    else if (message.type === 'error') refused(message);
  });
  ws.addEventListener('close', () => {
    if (state.ws !== ws) return;
    state.ws = null;
    offline();
    // A question in flight is lost with the line; say so rather than wait forever.
    if (state.asking) {
      showAnswer({ stage: 'failed', reason: 'The connection to the swarm dropped before the answer arrived. Try asking again.' });
    }
    // Each failed try waits twice as long, with some spread so that a
    // crowded coordinator is not asked by every page at the same moment.
    state.retry = setTimeout(connect, state.backoff * (0.75 + Math.random() / 2));
    state.backoff = Math.min(state.backoff * 2, SLOWEST_RETRY_MS);
  });
}

// A tab in the background keeps its line for a minute, then gives it back.
// A question being answered is never cut off.
function rest() {
  state.resting = null;
  if (!document.hidden || state.asking || !state.ws) return;
  const ws = state.ws;
  state.ws = null; // so its closing is not taken for a dropped line
  ws.close(1000, 'in the background');
  $('ask-button').disabled = true;
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(state.resting);
  state.resting = null;
  if (document.hidden) {
    state.resting = setTimeout(rest, HIDDEN_FOR_MS);
    return;
  }
  if (!state.ws) {
    state.backoff = 1000;
    connect();
  }
});

// Keep the line open through routers, and notice when it has died quietly.
setInterval(() => {
  const ws = state.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (Date.now() - state.heardAt > SILENT_FOR_MS) return ws.close();
  ws.send(JSON.stringify({ type: 'ping' }));
}, PING_EVERY_MS);

function offline() {
  $('live-offline').hidden = false;
  $('live-count').lastChild.textContent = 'Out of reach. Trying again…';
  $('live-count').querySelector('.dot').className = 'dot';
  $('ask-button').disabled = true;
}

// ---- who is lending, and what was just answered ----------------------------

function showLive(live) {
  state.live = live;
  $('live-offline').hidden = true;
  const count = $('live-count');
  count.querySelector('.dot').className = live.online ? 'dot live' : 'dot';
  count.lastChild.textContent = live.online ? `${plural(live.online, 'computer', 'computers')} lent right now` : 'No computers lent right now';
  $('review-note').hidden = !live.reviewed;
  if (live.model) $('ask-model').textContent = live.model.replace(/\s*\(.*\)$/, '');

  const machines = $('machines');
  machines.replaceChildren(
    ...live.machines.map((machine) => {
      const item = el('li', machine.busy ? 'busy' : '');
      const name = el('span', 'who');
      name.append(who(machine.name));
      item.append(el('span', `dot${machine.writes ? ' live' : ''}`), name);
      // Only a machine holding a language model can answer or check; the rest
      // are still loading one, or lend for embeddings.
      const what = !machine.writes ? 'getting ready' : machine.busy ? 'working' : machine.trusted ? 'checks others' : 'ready to answer';
      item.append(el('span', 'fine', what));
      return item;
    }),
  );
  if (live.online > live.machines.length) machines.append(el('li', 'fine', `and ${live.online - live.machines.length} more`));
  $('machines-empty').hidden = live.online > 0;

  $('answered').textContent = live.answered ? `· ${plural(live.answered, 'answer', 'answers')} so far` : '';
  renderFeed();
  $('feed-empty').hidden = live.feed.length > 0;
  updateAskButton();
  showCredits();
}

// ---- paying with credits ---------------------------------------------------

// A browser that has lent holds an account key. Its credits can pay for a
// question: it then costs what the machines that answer it earn, goes ahead of
// free questions, and is not held to the hourly limit.
async function loadBalance() {
  if (!state.key) return;
  try {
    const account = await fetchAccount(state.key);
    if (!account) state.key = null; // the coordinator no longer knows it
    else setBalance(account.balance);
  } catch {
    // Unreachable for now; the box works without credits.
  }
}

function setBalance(balance) {
  state.balance = balance;
  showCredits();
}

function showCredits() {
  const option = $('credits-option');
  const cost = state.live?.askCost;
  if (!state.key || state.balance === null || !cost) {
    option.hidden = true;
    return;
  }
  option.hidden = false;
  const box = $('use-credits');
  const enough = state.balance >= cost;
  box.disabled = !enough || Boolean(state.asking);
  if (!enough) box.checked = false;
  $('credits-text').textContent = enough
    ? `Pay with this browser's lending credits: ${plural(cost, 'credit', 'credits')} a question, answered ahead of free ones. You have ${state.balance.toLocaleString()}.`
    : `A question paid with lending credits costs ${plural(cost, 'credit', 'credits')}, and this browser has ${state.balance.toLocaleString()}. Lend a while longer to earn more.`;
}

function renderFeed() {
  const feed = state.live?.feed ?? [];
  $('feed').replaceChildren(
    ...feed.map((item) => {
      const li = el('li', item.status === 'failed' ? 'failed' : '');
      if (item.question) {
        li.append(el('p', 'feed-question', item.question));
        li.append(feedAnswer(item));
      } else if (item.status !== 'failed') {
        li.append(el('p', 'feed-private', item.hidden ? 'A question, taken off the page.' : 'A private question.'));
      }
      const line = el('p', 'fine');
      if (item.status === 'checked') line.append('Written by ', who(item.writer), ', checked by ', ...whoList(item.checkers));
      else if (item.status === 'trusted') line.append('Written by ', who(item.writer), ", the project's own machine");
      else line.append('Not answered: the machines could not finish it');
      if (item.status !== 'failed') line.append(` · ${item.seconds.toLocaleString()} s`);
      line.append(` · ${ago(item.at)}`);
      li.append(line);
      if (item.rewrites) li.append(el('p', 'fine off', `${plural(item.rewrites, 'draft was', 'drafts were')} turned down by the checkers first.`));
      return li;
    }),
  );
}
setInterval(renderFeed, 30_000); // keep "3 min ago" true

// A long answer is folded to a few lines, with a button to read the rest.
// Which ones are open survives the feed being drawn again.
const unfolded = new Set();

function feedAnswer(item) {
  const box = el('div', 'feed-answer prose');
  setProse(box, item.answer);
  const wrap = el('div', 'fold');
  wrap.append(box);
  if (unfolded.has(item.id)) wrap.classList.add('open');
  const button = el('button', 'quiet fold-button', unfolded.has(item.id) ? 'Show less' : 'Show all');
  button.type = 'button';
  button.hidden = true;
  button.setAttribute('aria-expanded', String(unfolded.has(item.id)));
  button.addEventListener('click', () => {
    const open = wrap.classList.toggle('open');
    if (open) unfolded.add(item.id);
    else unfolded.delete(item.id);
    button.textContent = open ? 'Show less' : 'Show all';
    button.setAttribute('aria-expanded', String(open));
  });
  wrap.append(button);
  // Only offer the button when there is more to see.
  requestAnimationFrame(() => {
    const long = wrap.classList.contains('open') || box.scrollHeight > box.clientHeight + 2;
    wrap.classList.toggle('long', long);
    button.hidden = !long;
  });
  return wrap;
}

// ---- asking ----------------------------------------------------------------

// A sentence that ends by pointing at the lending page.
function withLendLink(before, linkText, after = '') {
  const link = el('a', '', linkText);
  link.href = 'donate.html';
  return [before, link, after];
}

// Would this question be paid for with the browser's lending credits? Those
// go in when free questions are turned away.
const payingNow = () => Boolean(state.key && !$('credits-option').hidden && $('use-credits').checked && !$('use-credits').disabled);

function updateAskButton() {
  const open = state.ws?.readyState === WebSocket.OPEN;
  const live = state.live;
  const full = live?.full && !payingNow() ? live.full : null;
  const can = Boolean(open && live?.canAnswer && !full && !state.asking && $('question').value.trim());
  $('ask-button').disabled = !can;
  const note = $('ask-note');
  // Kept as it is while unchanged, so a screen reader hears it once.
  const say = (key, parts) => {
    // Why a question was just turned away stays until the box is typed in
    // or a question is sent: the next update must not wipe it unread.
    if (note.dataset.says === 'refused' && key === '') return;
    if (note.dataset.says === key) return;
    note.dataset.says = key;
    note.replaceChildren(...parts);
  };
  if (state.asking || !open || !live) say('', []);
  else if (!live.canAnswer) {
    if (live.online) say('few', ['Not enough computers that can answer are lent right now.']);
    else say('none', withLendLink('Questions open when someone lends a computer. ', 'Lend yours', '.'));
  } else if (full === 'busy') {
    say('busy', withLendLink('Every lent computer is busy right now. Try again in a minute, or ', 'lend yours', ': a lender\u2019s questions go first.'));
  } else if (full === 'today') {
    say('today', withLendLink('Today\u2019s free questions are used. They open again when someone lends a computer: ', 'lend yours', '.'));
  } else say('', []);
}

$('use-credits').addEventListener('change', updateAskButton);

$('question').addEventListener('input', () => {
  if ($('ask-note').dataset.says === 'refused') delete $('ask-note').dataset.says;
  $('ask-count').textContent = `${$('question').value.length} of 500`;
  updateAskButton();
});

// Enter asks; Shift+Enter starts a new line.
$('question').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('ask-form').requestSubmit();
  }
});

$('ask-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (!question || state.asking || state.ws?.readyState !== WebSocket.OPEN) return;
  state.question = question;
  delete $('ask-note').dataset.says;
  state.asking = 'pending';
  state.paying = payingNow();
  state.ws.send(JSON.stringify({ type: 'ask', question, show: $('show').checked, ...(state.paying ? { key: state.key } : {}) }));
  $('question').disabled = true;
  showAnswer({ stage: 'sending' });
  updateAskButton();
  showCredits();
});

function refused(message) {
  if (state.asking !== 'pending') return;
  state.asking = null;
  $('question').disabled = false;
  $('answer').hidden = true;
  updateAskButton();
  showCredits();
  const note = $('ask-note');
  note.dataset.says = 'refused';
  note.textContent = message.error;
}

// What the answer panel says at each stage. Text that is not yet checked is
// marked as such until two other machines have scored it.
function showAnswer(message) {
  const panel = $('answer');
  panel.hidden = false;
  panel.dataset.stage = message.stage;
  $('answer-question').textContent = state.question;
  const stage = $('answer-stage');
  const text = $('answer-text');
  const credit = $('answer-credit');
  const dot = panel.querySelector('.answer-stage .dot');
  // Still changing: screen readers wait for it rather than read each update.
  text.setAttribute('aria-busy', String(message.stage === 'writing' || message.stage === 'sending' || message.stage === 'waiting'));
  dot.className = 'dot';
  credit.textContent = '';
  $('answer-share').hidden = true;
  switch (message.stage) {
    case 'sending':
    case 'waiting':
      stage.textContent = message.ahead
        ? `Waiting for a computer to take it. ${plural(message.ahead, 'question is', 'questions are')} ahead of yours…`
        : 'Waiting for a computer to take it…';
      text.textContent = '';
      break;
    case 'writing':
      dot.className = 'dot live';
      stage.textContent = message.trusted
        ? `Being written by ${message.writer}, the project's own machine.`
        : `Being written by ${message.writer}. Checked once it is finished.`;
      setProse(text, message.text ?? '');
      break;
    case 'checking':
      dot.className = 'dot live';
      stage.textContent = message.checking?.length
        ? `Written by ${message.writer}. Being checked by ${names(message.checking)}…`
        : `Written by ${message.writer}. Waiting for two other computers to check it…`;
      if (message.text) setProse(text, message.text);
      break;
    case 'rewriting':
      dot.className = 'dot off';
      stage.textContent = `The checkers turned down ${message.turnedDown}'s draft: it was not what the model writes. Another computer is writing it again.`;
      text.textContent = '';
      break;
    case 'done':
      dot.className = 'dot live';
      stage.textContent = message.trusted
        ? `Written by ${message.writer}, the project's own machine.`
        : `Checked by ${names(message.checkers)}.`;
      setProse(text, message.text);
      if (!message.trusted) credit.append('Written by ', who(message.writer), ' · ');
      credit.append(
        [
          `${message.seconds.toLocaleString()} s`,
          message.rewrites ? `${plural(message.rewrites, 'draft', 'drafts')} turned down first` : null,
          message.shown
            ? 'Added to the public feed'
            : message.reviewing
              ? 'Added to the public feed once it passes a second check'
              : (message.notShown ?? 'Not shown publicly'),
          message.paid ? `${plural(message.paid, 'credit', 'credits')} spent` : null,
        ]
          .filter(Boolean)
          .join(' · '),
      );
      offerShare(message);
      return finished(message);
    case 'failed':
      dot.className = 'dot off';
      stage.textContent = message.reason ?? 'It could not be answered.';
      if (state.paying && message.balance !== undefined) credit.textContent = 'Your credits were given back.';
      text.textContent = '';
      return finished(message);
    default:
      break;
  }
  return undefined;
}

// ---- sharing an answer -----------------------------------------------------

function offerShare(message) {
  state.share = { text: shareText({ question: state.question, ...message }), url: SITE };
  $('share-note').textContent = '';
  $('share-post').href = `https://x.com/intent/post?${new URLSearchParams(state.share)}`;
  $('answer-share').hidden = false;
}

$('share-button').addEventListener('click', async () => {
  if (!state.share) return;
  const note = $('share-note');
  // The device's own share sheet where there is one (phones, mostly).
  if (navigator.share) {
    try {
      await navigator.share(state.share);
      return;
    } catch (error) {
      if (error.name === 'AbortError') return; // they closed the sheet
    }
  }
  try {
    await navigator.clipboard.writeText(`${state.share.text} ${state.share.url}`);
    note.textContent = 'Copied. Paste it anywhere.';
  } catch {
    note.textContent = 'This browser would not copy it. Select the answer and copy it by hand.';
  }
});

function finished(message) {
  state.asking = null;
  state.paying = false;
  if (message?.balance !== undefined) state.balance = message.balance;
  showCredits();
  $('question').disabled = false;
  $('question').value = '';
  $('ask-count').textContent = '0 of 500';
  updateAskButton();
  // Answered while the tab was in the background: it may now give its line back.
  if (document.hidden) state.resting ??= setTimeout(rest, HIDDEN_FOR_MS);
}

connect();
loadBalance();
