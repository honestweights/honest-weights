// The Claude check on text before the front page shows it (worker/review.mjs),
// against a stand-in for Anthropic's API, so nothing is spent.
// Run with: node --test (after npm ci --prefix worker)

import test from 'node:test';
import assert from 'node:assert/strict';

let createReviewer = null;
let REVIEW_MODEL = null;
try {
  ({ createReviewer, REVIEW_MODEL } = await import('../worker/review.mjs'));
} catch {
  // The SDK is not installed: npm ci --prefix worker.
}
const skip = createReviewer ? false : 'the Worker’s dependencies are not installed (npm ci --prefix worker)';

// Answers each request with `reply(body)`: a Message object, or a number for
// an HTTP error.
function fakeAnthropic(reply) {
  const requests = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), body, headers: new Headers(init.headers) });
    const answer = reply(body);
    if (typeof answer === 'number') {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'no' } }), { status: answer, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, requests };
}

const message = (fields) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: REVIEW_MODEL,
  content: [{ type: 'text', text: JSON.stringify(fields) }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 300, output_tokens: 20 },
});
const quiet = { warn: () => {} };

function memoryStore() {
  const values = new Map();
  return { loadValue: (key) => values.get(key), saveValue: (key, value) => values.set(key, value) };
}

test('without a key there is no reviewer', { skip }, () => {
  assert.equal(createReviewer({ apiKey: '' }), null);
});

test('it asks the cheap model for a yes or no in a fixed shape, with the text as data', { skip }, async () => {
  const anthropic = fakeAnthropic(() => message({ show: true, reason: 'fine' }));
  const review = createReviewer({ apiKey: 'test-key', fetch: anthropic.fetch, log: quiet });
  assert.equal(await review({ question: 'How do rainbows form?', answer: 'Light bends in raindrops.' }), true);
  const [{ url, body, headers }] = anthropic.requests;
  assert.match(url, /\/v1\/messages$/);
  assert.match(`${headers.get('x-api-key')} ${headers.get('authorization')}`, /\btest-key\b/);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.equal(body.output_config.format.type, 'json_schema');
  assert.equal(body.output_config.effort, 'low');
  assert.deepEqual(JSON.parse(body.messages[0].content), { question: 'How do rainbows form?', answer: 'Light bends in raindrops.' });
});

test('a no, a refusal, an error and a garbled answer are never a yes', { skip }, async () => {
  const replies = [
    message({ show: false, reason: 'personal-information' }),
    { ...message({}), content: [], stop_reason: 'refusal' },
    500,
    { ...message({}), content: [{ type: 'text', text: 'not json' }] },
    { ...message({ show: true, reason: 'fine' }), stop_reason: 'max_tokens' },
  ];
  const anthropic = fakeAnthropic(() => replies.shift());
  const review = createReviewer({ apiKey: 'k', fetch: anthropic.fetch, log: quiet });
  assert.equal(await review({ name: 'Sam at 4 Elm Road' }), false);
  assert.equal(await review({ name: 'x' }), false);
  assert.equal(await review({ name: 'x' }), null);
  assert.equal(await review({ name: 'x' }), null);
  assert.equal(await review({ name: 'x' }), null);
});

test('it stops at the day’s allowance, which survives a restart and resets the next day', { skip }, async () => {
  const anthropic = fakeAnthropic(() => message({ show: true, reason: 'fine' }));
  const store = memoryStore();
  let now = Date.parse('2026-12-10T09:00:00Z');
  const make = () => createReviewer({ apiKey: 'k', fetch: anthropic.fetch, store, now: () => now, perDay: 2, log: quiet });
  const review = make();
  assert.equal(await review({ name: 'a' }), true);
  assert.equal(await review({ name: 'b' }), true);
  assert.equal(await review({ name: 'c' }), null);
  assert.equal(await make()({ name: 'c' }), null);
  assert.equal(anthropic.requests.length, 2);
  now += 24 * 60 * 60_000;
  assert.equal(await make()({ name: 'c' }), true);
});
