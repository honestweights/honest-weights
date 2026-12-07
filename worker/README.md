# The coordinator on Cloudflare Workers

The swarm's coordinator, run as a Cloudflare Worker on the free plan. The pages stay on GitHub Pages and call this from another origin.

- `index.mjs` adds CORS headers for the origins in `ALLOWED_ORIGINS` and sends every `/api/` request, and every node's WebSocket, to one Durable Object.
- `swarm-object.mjs` is that Durable Object. It holds one `Swarm` and one `Ledger` and answers through `lib/protocol.mjs`, the same code as the Node coordinator (`coordinator.mjs`). Nodes hold a WebSocket open through the Hibernation API.
- `storage.mjs` saves accounts, jobs and results in the object's SQLite database, as `lib/store.mjs` does with files.

The only tool it needs is Wrangler, run with `npx`. Nothing is added to the project's dependencies.

## Run it on this machine

```bash
cd worker
echo "SWARM_API_KEY=$(openssl rand -hex 16)" > .dev.vars
npx wrangler@4.165.0 dev --port 8811
```

`.dev.vars` is not committed. The key is the operator's: it queues free jobs and starts trusted nodes. On a Worker there is no "operator's own machine", so without a key nobody can queue a free job.

Then, from the repository root, two simulated nodes take a job over WebSockets and the script checks the result:

```bash
SWARM_API_KEY=... node scripts/worker-smoke.mjs --url http://localhost:8811
```

Add `--language` for three nodes and a language job as well: one writes, two check.

A lending page served by the Node coordinator can point at the Worker for testing with `?coordinator=http://localhost:8811/`. Only local addresses are accepted from a link. The Worker must list the page's origin:

```bash
npx wrangler@4.165.0 dev --port 8811 --var "ALLOWED_ORIGINS:https://honestweights.github.io,http://localhost:8812"
```

## How nodes talk to it

A node joins over HTTP (`POST /api/nodes`), then opens `api/nodes/socket` (named in `/api/config` as `socket`) and says hello with its node id and token. Tasks are sent to it one at a time as work appears; results go back on the same socket. The messages are listed in `lib/protocol.mjs`. On the free plan, messages over an open WebSocket do not count as requests; opening it does (measured on 7 December 2026: 1,450 messages, 55 requests).

If the socket cannot be opened, the lending page and the native app fall back to long-polling `/api/nodes/poll`, which the Worker also answers.

## What is kept, and what is not

Saved in SQLite: accounts and credits, the treasury, grants, every job with its texts and results, and the totals on the board. Accounts are written at most every five seconds while work is running, and only those whose numbers changed, because the free plan allows 100,000 rows written a day.

Kept in memory only, as in the Node coordinator: tasks in progress, leases, and each node's record of checks and strikes. While work is open, a one-second timer keeps the object awake. When nothing is open the timer stops and the object may sleep. It keeps its sockets while asleep, and each socket carries what is needed to know its node again. If the object is restarted with work open (a new version deployed, say), unfinished jobs start again from the beginning.

## Settings

- `ALLOWED_ORIGINS` (var): comma-separated origins whose pages may call the API.
- `STRICT_PAIRING` (var): `"true"` stops two nodes from one address or account checking each other. The address is `cf-connecting-ip`.
- `SOURCE_URL` (var, optional): where this version's source can be had, served at `/source`.
- `SWARM_API_KEY` (secret): `npx wrangler@4.165.0 secret put SWARM_API_KEY`.
