// The reviewer's side of the proof: paste a submitted result (or its link),
// re-score its proof on this machine, and say whether it holds.

import { verifyProof } from './crosscheck-engine.js';

const $ = (id) => document.getElementById(id);

// Accepts the JSON from an issue (with or without a ```json fence or a RESULT
// prefix) or a result link with ?r= in it.
export function readSubmission(text) {
  const trimmed = String(text ?? '').trim();
  if (/^https?:\/\//.test(trimmed)) {
    const packed = new URL(trimmed).searchParams.get('r');
    if (!packed) throw new Error('That link has no result in it (no ?r=).');
    const base64 = packed.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))));
    return JSON.parse(json).result;
  }
  const body = trimmed.replace(/^```\w*\n?/, '').replace(/\n?```$/, '').replace(/^RESULT\s+/, '');
  return JSON.parse(body);
}

const percent = (share) => `${(100 * share).toFixed(1)}%`;

async function check() {
  $('verdict').hidden = true;
  let result;
  try {
    result = readSubmission($('input').value);
  } catch (error) {
    $('status').textContent = `That could not be read: ${error.message}`;
    return;
  }
  $('check').disabled = true;
  $('status').textContent = 'Loading the model and re-scoring the proof…';
  try {
    const outcome = await verifyProof(result, {
      onProgress: ({ phase, percent: done }) => {
        if (phase === 'download' && Number.isFinite(done)) $('status').textContent = `Downloading the model: ${Math.round(done)}%`;
      },
    });
    if (!('worstMargin' in outcome)) {
      $('status').textContent = outcome.why;
      return;
    }
    $('verdict-words').textContent = outcome.holds
      ? 'The proof holds: the model ran where this result came from.'
      : 'The proof does not hold. Do not add this row without finding out why.';
    $('worst').textContent = outcome.worstMargin.toFixed(2);
    $('rival').textContent = percent(outcome.sameRival);
    $('count').textContent = String(outcome.tokens);
    $('limit-margin').textContent = String(outcome.limits.marginTolerance);
    $('limit-rival').textContent = percent(outcome.limits.rivalAgreement);
    $('device').textContent = outcome.device === 'webgpu' ? 'this graphics chip' : 'this processor';
    $('verdict').hidden = false;
    $('status').textContent = '';
  } catch (error) {
    $('status').textContent = String(error.message ?? error);
  } finally {
    $('check').disabled = false;
  }
}

if (typeof document !== 'undefined' && $('check')) $('check').addEventListener('click', check);
