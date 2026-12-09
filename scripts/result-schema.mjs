// What a measurement in the public ledger must look like.
//
// Results arrive from strangers, through a public form, and end up on a public
// page. So everything is checked here: only known fields, sensible numbers,
// and short plain text. Anything else is refused.

const TESTS = new Set(['qwen3-4b-q4-native-1', 'smollm2-135m-q4-web-1', 'qwen3.5-2b-q4-web-1']);
const SOURCES = new Set(['ci', 'issue', 'maintainer']);
// GitHub's own rule for usernames: letters, digits and single inner hyphens, up to 39 characters.
export const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const isNumber = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const isWhole = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
// Printable text of a sensible length, with nothing that could be markup.
const isLabel = (value, max) => typeof value === 'string' && value.length >= 1 && value.length <= max && /^[\p{L}\p{N} .,()+@/_:-]+$/u.test(value);

// Returns a list of problems; an empty list means the row is acceptable.
export function problemsWith(row) {
  const problems = [];
  const need = (ok, message) => {
    if (!ok) problems.push(message);
  };
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return ['not an object'];
  const allowed = new Set([
    'id', 'test', 'label', 'kind', 'runtime', 'os', 'browser', 'worstMargin', 'largestScoreGap', 'sameRival',
    'identicalDrafts', 'drafts', 'tamperedMargin', 'withinLimits', 'measuredAt', 'source', 'by',
  ]);
  for (const key of Object.keys(row)) need(allowed.has(key), `unknown field "${key}"`);
  need(typeof row.id === 'string' && /^[a-z0-9-]{3,60}$/.test(row.id), 'id must be lowercase letters, digits and hyphens');
  need(TESTS.has(row.test), 'test is not one this project runs');
  need(isLabel(row.label, 80), 'label must be 1 to 80 plain characters');
  need(row.kind === 'gpu' || row.kind === 'cpu', 'kind must be "gpu" or "cpu"');
  need(row.runtime === 'native' || row.runtime === 'browser', 'runtime must be "native" or "browser"');
  need(isLabel(row.os, 30), 'os must be 1 to 30 plain characters');
  need(row.browser === undefined || isLabel(row.browser, 40), 'browser must be 1 to 40 plain characters');
  need(isNumber(row.worstMargin, 0, 1000), 'worstMargin out of range');
  need(isNumber(row.largestScoreGap, 0, 1000), 'largestScoreGap out of range');
  need(row.sameRival === null || isNumber(row.sameRival, 0, 1), 'sameRival must be between 0 and 1, or null if it was not measured');
  need(isWhole(row.drafts, 1, 100), 'drafts out of range');
  need(isWhole(row.identicalDrafts, 0, row.drafts ?? 0), 'identicalDrafts must be between 0 and drafts');
  need(isNumber(row.tamperedMargin, 0, 1000), 'tamperedMargin out of range');
  need(typeof row.withinLimits === 'boolean', 'withinLimits must be true or false');
  need(typeof row.measuredAt === 'string' && /^20\d\d-\d\d-\d\d$/.test(row.measuredAt), 'measuredAt must be a date like 2026-12-07');
  const source = row.source;
  need(source && typeof source === 'object' && SOURCES.has(source.type), 'source.type must be "ci", "issue" or "maintainer"');
  need(
    source && (source.url === undefined || (typeof source.url === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|actions\/runs)\/\d+$/.test(source.url))),
    'source.url must be an issue or a workflow run on GitHub',
  );
  // Whoever sent a row in, through an issue or a link the maintainer entered,
  // is credited by their GitHub username.
  need(
    row.by === undefined || (['issue', 'maintainer'].includes(source?.type) && typeof row.by === 'string' && GITHUB_LOGIN.test(row.by)),
    'by must be the GitHub username of whoever sent the row in, through an issue or a link',
  );
  return problems;
}

// Turns what the measuring page produced, plus the name its owner gave the
// hardware, into a ledger row.
export function rowFromBrowserResult(result, label, { id, source }) {
  return {
    id,
    test: result.test,
    label,
    kind: result.device === 'webgpu' ? 'gpu' : 'cpu',
    runtime: 'browser',
    os: result.os,
    browser: result.browser,
    worstMargin: result.worstMargin,
    largestScoreGap: result.largestScoreGap,
    sameRival: result.sameRival,
    identicalDrafts: result.identicalDrafts,
    drafts: result.drafts,
    tamperedMargin: result.tamperedMargin,
    withinLimits: result.withinLimits,
    measuredAt: result.measuredAt,
    source,
  };
}

// Before a browser result joins the record, a person re-scores its proof on
// public/verify.html and says so with --proof-checked. Results made before
// proofs existed, and command-line results (which have none yet), need
// --no-proof with a reason instead. Returns a problem, or null to go ahead.
export function proofProblem(result, { proofChecked = false, noProof = null } = {}) {
  if (noProof) return null;
  if (result?.runtime !== 'browser') return null;
  if (!result.proof) return 'this browser result has no proof (it was made before proofs existed, or edited); add --no-proof "reason" only if you are sure it is genuine';
  if (!proofChecked) return 'check the proof first: paste the result into public/verify.html, and if it holds, run this again with --proof-checked';
  return null;
}
