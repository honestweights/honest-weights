# gpu-swarm

Donate your GPU by opening a browser tab. A volunteer swarm for batch AI jobs, where no node is trusted, every result is checked by a second one, and everything computed is public.

This is a working prototype of the first, deliberately narrow version: **batch text embeddings**. Latency does not matter for batch work, and embeddings are easy to compare, which makes them the right place to start.

## Why would anyone donate?

Two reasons, both built in:

- **You get compute back.** A node earns 1 credit for every text it embeds that another node confirms. Queuing a job costs 2 credits per text, because two nodes compute each one. Give compute while your machine is idle, spend it when you need some.
- **The output belongs to everyone.** Every job's texts and embeddings are a public download. Donors are building open datasets, not doing a stranger's private work.

## Try it

Needs Node 20 or newer and a browser. Nothing to install.

```bash
node coordinator.mjs
```

1. Open `http://localhost:8787/` in **two** tabs and press **Start donating** in each. The first run downloads the model (about 90 MB).
2. Open `http://localhost:8787/dashboard` and press **Seed a demo job**. Both tabs earn credits.
3. Open `http://localhost:8787/submit` and spend some of those credits on a job of your own.
4. Back on the dashboard, download the results of any finished job.

From the command line, the operator can queue a free job, one text per line:

```bash
node submit.mjs texts.txt --out embeddings.jsonl
```

Add `?cpu=1` to a tab to force the CPU path instead of WebGPU.

### See cheats get caught

| Open this | What it does | What happens |
| --- | --- | --- |
| `/?cheat=1` | returns random vectors | disagrees with honest nodes, gets strikes, is banned |
| `/?collude=1` in two tabs | both return the same wrong vectors | they agree with each other, so with no trusted node they are believed and paid |
| `/?trusted=1` | a trusted node, only allowed on the coordinator machine | re-checks the colluders' work, bans them, takes back their credits, replaces the wrong results |

To let other machines on your network join, bind to all interfaces:

```bash
node coordinator.mjs --host 0.0.0.0
```

Other devices then join at `http://<this machine's address>:8787/`. Over plain `http://` they run on **CPU only**: browsers offer WebGPU, and the cache that stores the model, only on HTTPS pages or on localhost.

### HTTPS, so other devices can use their GPUs

```bash
node coordinator.mjs --host 0.0.0.0 --https
```

This adds an HTTPS listener on port 8443 and prints the addresses to share, such as `https://192.168.1.20:8443/`. The certificate is made for this machine's local names and addresses and kept in `.certs/`, which is ignored by git. It is remade when the machine's addresses change.

- With [mkcert](https://github.com/FiloSottile/mkcert) installed, the certificate comes from mkcert's local authority. This machine trusts it. Another device shows a warning until you install mkcert's root certificate on it (`mkcert -CAROOT` shows where the file is). Never share the `rootCA-key.pem` beside it.
- Without mkcert, the certificate is self-signed with openssl and every browser warns first.

This is for a home or office network. For strangers on the internet, put the coordinator behind a real domain with a real certificate, and set `SWARM_API_KEY`.

## How it works

```
donor's job ──texts──▶ coordinator ──task (16 texts)──▶ browser tab A ─┐
(paid in credits)          ▲         ──same task──────▶ browser tab B ─┤
                           └────────── embeddings, compared ◀──────────┘
                           │
                           └──▶ credits to A and B, results published
```

- **Coordinator** (`coordinator.mjs`, `lib/`): a dependency-free Node server. It splits a job into tasks, hands each task to two different nodes over HTTP long-polling, compares what comes back, pays credits, and publishes results.
- **Node** (`public/`): a web page that runs the embedding model with [Transformers.js](https://github.com/huggingface/transformers.js) on WebGPU, inside a web worker, falling back to CPU (WASM) when there is no GPU.

### Verification

Different hardware gives slightly different floating-point results, so results are never compared bit for bit.

- Two results **agree** when every text's vectors have a cosine similarity of at least 0.999.
- A task is **verified** when two nodes agree. Only verified results reach the job output, and only verified work earns credits.
- If two nodes disagree, the task is **disputed** and a third node breaks the tie. The node left out of the agreeing group gets a **strike**. Three strikes ban it.
- New nodes are on **probation**: a node may have only two unverified results outstanding, plus one for every result it has had verified. This stops a fast cheat from taking the whole queue before its first strike lands.
- A node that takes a task and disappears loses its lease after 60 seconds and the task is reassigned.

### Trusted nodes and known-answer checks

Agreement cannot stop two nodes that agree on a lie, and once work earns credits that lie pays. The fix is a node the operator runs and trusts, started with `/?trusted=1` on the coordinator machine (or with the operator key).

- A trusted node's answer is taken as correct. Any task it computes becomes a known-answer check on whoever else computed it.
- It goes first to **live tasks** that the least-proven nodes are working on, as their partner. A node whose answer does not match is banned on the spot.
- With no live task to join, it **re-computes tasks that two untrusted nodes already agreed on**, suspects first, then the least-proven nodes, in a random order. If they agreed on a wrong answer, both are banned, the credits they earned this session are taken back, the rest of their unchecked work jumps the queue, and the published result is replaced with the right one.
- Nodes cannot tell which of their tasks are being checked. The check tasks are real tasks from real jobs, not recycled old ones. Recycled tasks would not work here: finished jobs are public, so a cheat could look the answers up.
- While a trusted node is online, a new node may pile up only 4 unchecked tasks. That allowance doubles with every check it passes, so honest nodes are soon unrestricted and a colluding pair is stopped after a handful of tasks.
- The job board shows how many of each job's tasks a trusted node has confirmed.

With no trusted node online the swarm still runs, on agreement alone, and the dashboard says so. Unchecked work is re-checked when a trusted node returns, as long as the coordinator has not restarted in between.

`--strict-pairing` adds a cheaper defence for public use: two nodes from the same account or the same address are never paired with each other. It is off by default because it would stop the two-tabs-on-one-machine demo from working.

### Accounts and credits

- An account is a random key made by the coordinator and kept in the donor's browser. There are no emails or passwords. The donate page shows the key so it can be copied to another device.
- Only a hash of each key is saved on the coordinator.
- A donor's job costs `texts × 2` credits up front. A job that fails (its tasks never reach agreement) is refunded in full.
- The operator can queue jobs for free, from the coordinator's own machine or with `SWARM_API_KEY`. That is how the first credits enter circulation.

### What is public, and what is saved

- Anyone can list jobs, read a job's texts, and download its embeddings. There is no private mode.
- Accounts and jobs are saved under `data/` (change with `--data`, or `--no-save` to keep nothing). Finished jobs and balances survive a restart. A job that was still running is queued again from the start.

### API

| Request | Who | What |
| --- | --- | --- |
| `GET /api/state` | anyone | nodes, jobs, top donors |
| `GET /api/jobs/:id` | anyone | a job's details |
| `GET /api/jobs/:id/texts` | anyone | its input texts |
| `GET /api/jobs/:id/download` | anyone | texts and embeddings, one JSON object per line |
| `GET /api/jobs/:id/result` | anyone | raw float32 embeddings |
| `POST /api/accounts` | anyone | make an account, returns its key |
| `GET /api/accounts/me` | `x-account-key` | balance |
| `POST /api/jobs` | `x-account-key`, or the operator | queue a job |

## What has been tested

- `node --test` runs the coordinator over real HTTP with simulated nodes: honest nodes with float noise, a cheat, a colluding pair, a trusted node, a node that vanishes, malformed results, auth, earning and spending credits, refusals when credits are short, public downloads, strict pairing, and a restart with saved state.
- End to end in a browser on one Apple Silicon Mac: a WebGPU tab and a CPU tab agreed on every task of several jobs, including one reached over HTTPS at the network address. A cheating tab was banned after 4 results. Two accounts each earned 320 credits from a seeded job, one spent 12 on a 6-text job, and its results downloaded correctly before and after a restart. Output embeddings were checked for sense: paraphrases scored 0.67 to 0.81, unrelated sentences near 0. Two colluding tabs got a fake 320-text job accepted and paid; a trusted tab then re-checked all 20 tasks, banned both, took back their 640 credits and replaced the results, in memory and on disk.

Not yet tested: nodes on different machines, other GPU vendors, other browsers, or anything over the public internet.

## Limits you should know about

- **Collusion is only caught while someone trusted is checking.** Without a trusted node online, two nodes that return the same wrong answer are believed and paid. A trusted node catches them later only if the coordinator has not restarted, and credits they already spent are not recovered: their balance just goes negative.
- **One trusted node is a bottleneck and a single point of trust.** It can only re-check as fast as one machine computes, and whoever runs it could publish wrong answers unchallenged.
- **Being caught costs a cheat very little.** Accounts are free, so a banned cheat can come back as a new node and get a few more tasks in before the next check.
- **Anyone can publish text through it.** A donor's job is shown and served to everyone. A public swarm would need limits and moderation.
- **Credits are not money** and nothing stops inflation: operator jobs mint them, and a dispute pays three nodes for a job that charged for two.
- **Accounts are a key in a browser.** Lose the key and the credits are gone. Over plain `http://` the key travels unencrypted.
- **Throughput is halved** by design: every text is computed twice.
- **One model per coordinator**, and embeddings only.
- **Storage is plain files** read whole into memory on download. Fine for a prototype, not for millions of texts.

## Where this could go

1. Make cheating cost something: credits that only become spendable once checked, and a waiting period or stake for new accounts.
2. Several trusted nodes that also check each other, and once nodes are proven, spot-checking instead of duplicating everything, to win back throughput.
3. A first flagship dataset that people would want to exist, embedded in public by the swarm.
4. More workloads: dataset labelling and model evals first, then batch LLM inference.
5. Deterministic inference across hardware, so a result can be checked exactly instead of approximately.

## Layout

| Path | What it is |
| --- | --- |
| `coordinator.mjs` | HTTP and HTTPS server, routes, command line |
| `lib/swarm.mjs` | Scheduling, verification, strikes |
| `lib/ledger.mjs` | Accounts and credits |
| `lib/store.mjs` | Saving accounts, jobs and results as files |
| `lib/certs.mjs` | Local HTTPS certificate |
| `public/index.html`, `app.js`, `embed-worker.js`, `account.js` | The donate page and the model worker |
| `public/submit.html`, `submit.js` | Queue a job with credits |
| `public/dashboard.html`, `dashboard.js` | Job board, donor board, live nodes |
| `submit.mjs` | Command-line client for operator jobs |
| `test/swarm.test.mjs` | Tests with simulated nodes |

## Licence

MIT. See [LICENSE](LICENSE).
