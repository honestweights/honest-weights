// The words the front page's Share button offers (public/share.js).
// Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { shareText } from '../public/share.js';

const LINK = 23; // what a link counts for in a post, whatever its length

test('a shared answer says what happened, truthfully for each kind of answer', () => {
  const checked = shareText({ question: 'Why is the sky blue?', checkers: ['Honest Weights'], seconds: 6.2 });
  assert.equal(checked, 'I asked \u201cWhy is the sky blue?\u201d and a stranger\u2019s computer answered in 6.2 s. Another computer checked every word. Idle computers, lent to run open AI for anyone:');
  assert.match(shareText({ question: 'Q', checkers: ['a', 'b'], seconds: 3 }), /2 other computers checked every word/);
  // Written by the project's own machine: nobody else checked it, so it does not say so.
  const own = shareText({ question: 'Q', trusted: true, checkers: [], seconds: 3 });
  assert.match(own, /a lent computer running an open AI model answered in 3 s\./);
  assert.doesNotMatch(own, /checked/);
});

test('a shared answer names no lender, and the longest fits in one post with its link', () => {
  const longest = shareText({ question: 'W'.repeat(500), checkers: ['@someone', '@another', 'a lender'], seconds: 179.9 });
  assert.ok(longest.length + 1 + LINK <= 280, `${longest.length} characters`);
  assert.doesNotMatch(longest, /@/);
  assert.match(longest, /\u2026\u201d/, 'a long question is cut with an ellipsis');
});
