#!/usr/bin/env node
// Add credits to an account, as the operator. This is the manual version of
// selling credits: take payment however you like, then run this. A payment
// provider's webhook would make the same request.
//
//   node grant.mjs <account id> <credits> --note "invoice 42"

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const positional = args.filter((arg, index) => !arg.startsWith('--') && !(args[index - 1] ?? '').startsWith('--'));
const [account, credits] = positional;

if (!account || !Number.isInteger(Number(credits)) || Number(credits) <= 0) {
  console.log(`Usage: node grant.mjs <account id> <credits> [--note "why"] [--url http://localhost:8787]

The account id is shown on the donate page and on the "Queue a job" page. It is
not the account key. Run this on the coordinator machine, or set SWARM_API_KEY.`);
  process.exit(1);
}

const base = flag('url', 'http://localhost:8787').replace(/\/$/, '');
const response = await fetch(`${base}/api/accounts/grant`, {
  method: 'POST',
  headers: process.env.SWARM_API_KEY ? { authorization: `Bearer ${process.env.SWARM_API_KEY}` } : {},
  body: JSON.stringify({ account, credits: Number(credits), note: flag('note', '') }),
});
const body = await response.json().catch(() => ({}));
if (!response.ok) {
  console.error(`Not granted: HTTP ${response.status} ${body.error ?? ''}`.trim());
  process.exit(1);
}
console.log(`Granted ${credits} credits to ${body.name || 'account'} ${body.id}.`);
console.log(`Balance ${body.balance}, of which ${body.purchasedBalance} purchased.`);
