// The check that decides whether the swarm's limits hold on every maker's
// graphics (scripts/check-limits.mjs). Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRows, makerOf, verdict } from '../scripts/check-limits.mjs';
import { DEFAULT_TOLERANCES } from '../lib/catalogue.mjs';

const row = (label, fields = {}) => ({ label, worstMargin: 0.4, largestScoreGap: 0.6, sameRival: 0.97, tamperedMargin: 38, ...fields });

test('graphics are told apart by maker from the name the browser reported', () => {
  assert.equal(makerOf('Intel UHD Graphics'), 'Intel');
  assert.equal(makerOf('AMD Radeon Vega 8 Graphics'), 'AMD');
  assert.equal(makerOf('NVIDIA GeForce GTX 1650'), 'NVIDIA');
  assert.equal(makerOf('Apple M4'), 'Apple');
  assert.equal(makerOf('AMD Ryzen 5 3550H'), null);
});

test('the limits hold only when NVIDIA, AMD and Intel all stay inside every one of them', () => {
  const rows = [row('NVIDIA GeForce GTX 1650'), row('AMD Radeon Vega 8 Graphics'), row('Intel UHD Graphics')];
  assert.equal(verdict(checkRows(rows, DEFAULT_TOLERANCES)).holds, true);

  const missing = verdict(checkRows(rows.slice(1), DEFAULT_TOLERANCES));
  assert.equal(missing.holds, false);
  assert.deepEqual(missing.missing, ['NVIDIA']);

  const wide = verdict(checkRows([...rows.slice(0, 2), row('Intel UHD Graphics', { worstMargin: 3.4 })], DEFAULT_TOLERANCES));
  assert.equal(wide.holds, false);
  assert.equal(wide.broken[0].row.label, 'Intel UHD Graphics');
});

test('a machine near a limit passes but is marked for a second look', () => {
  const [near] = checkRows([row('Intel UHD Graphics', { worstMargin: 2.6, sameRival: 0.82 })], DEFAULT_TOLERANCES);
  assert.ok(near.checks.every((check) => check.ok));
  assert.deepEqual(near.checks.filter((check) => check.close).map((check) => check.name), ['worst word below the top choice', 'same runner-up words']);
});
