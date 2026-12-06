# gpu-swarm

**Lend us your GPU while you are away. Get AI when you are back.**

Open a browser tab and your graphics card does AI work for other people. You earn credits, and spend them to put an open language model to work on your own texts. No node is trusted: every result is checked by other nodes before it counts.

This is a working prototype. It runs two kinds of batch job:

- **Language-model jobs.** An open language model follows your instruction for every text: summarise, classify, label, extract, translate.
- **Embedding jobs.** Each text becomes a vector for search or clustering.

## Why would anyone donate?

- **You get AI back.** Idle GPU time earns credits. Credits buy language-model work on your own texts.
- **The output is open by default.** Unless someone pays to keep a job unlisted, its texts and results are a public download.

## How this can make money

The code is MIT licensed. The income is in running a swarm:

| Lever | How it works here |
| --- | --- |
| **Sell credits** | People who would rather pay than donate buy credits. `node grant.mjs <account id> <credits>` adds them; a payment provider's webhook would make the same call. |
| **Operator fee** | Every paid job costs 10% more than the nodes are paid for it (`--fee`). The difference is yours. |
| **Unlisted jobs** | Free-tier jobs are public. Keeping a job off the public board is only possible with purchased credits. |

The dashboard shows credits sold and fees kept. Taking actual payments is not built: that needs your own payment account.

## Try it

Needs Node 20 or newer and a browser with WebGPU. Nothing to install.

```bash
node coordinator.mjs
```

1. Open `http://localhost:8787/?trusted=1` and press **Start donating**. Tick **Also run the language model** (a 2.8 GB download for the default model).
2. Open `http://localhost:8787/` in a second tab and do the same.
3. Open `http://localhost:8787/dashboard` and press **Seed a language job**. Both tabs earn credits.
4. Open `http://localhost:8787/submit` and spend those credits on a job of your own.

Language jobs need either three nodes, or two if one is trusted (see below). Embedding jobs need two of any kind.

From the command line, the operator can queue a free embedding job, one text per line:

```bash
node submit.mjs texts.txt --out embeddings.jsonl
```

Add `?cpu=1` to a tab to force the CPU path instead of WebGPU, and `?llm=1` to tick the language-model box for you.

### See cheats get caught

| Open this | What it does | What happens |
| --- | --- | --- |
| `/?cheat=1` | returns random vectors | disagrees with honest nodes, gets strikes, is banned |
| `/?collude=1` in two tabs | both return the same wrong vectors | they agree with each other, so with no trusted node they are believed and paid |
| `/?trusted=1` | a trusted node, only allowed on the coordinator machine | re-checks the colluders' work, bans them, takes back their credits, replaces the wrong results |

### Other machines

```bash
node coordinator.mjs --host 0.0.0.0 --https
```

This also serves HTTPS on port 8443 and prints the addresses to share, such as `https://192.168.1.20:8443/`. HTTPS matters: browsers only offer WebGPU, and the cache that stores models, on HTTPS pages or on localhost.

- With [mkcert](https://github.com/FiloSottile/mkcert) installed, the certificate comes from mkcert's local authority. This machine trusts it. Another device shows a warning until you install mkcert's root certificate on it (`mkcert -CAROOT` shows where the file is). Never share the `rootCA-key.pem` beside it.
- Without mkcert, the certificate is self-signed with openssl and every browser warns first.

This is for a home or office network. For strangers on the internet, put the coordinator behind a real domain with a real certificate, and set `SWARM_API_KEY`.

## Which language model

The default is `onnx-community/Qwen3-4B-ONNX` at `q4f16` precision: a 4-billion-parameter open model, and the strongest established one packaged to run in a browser tab at the time of writing. Change it with `--llm-model` and `--llm-dtype`. Every node must run the same weights at the same precision.

Be clear about the ceiling. The best open models are in the 27-to-120-billion-parameter class and need 20 to 80 GB of GPU memory. A browser tab cannot run them. Reaching them means a native donor app instead of a tab; the checking scheme below would carry over unchanged.

## How it works

- **Coordinator** (`coordinator.mjs`, `lib/`): a dependency-free Node server. It splits jobs into tasks, hands them to nodes over HTTP long-polling, checks what comes back, pays credits, and publishes results.
- **Node** (`public/`): a web page that runs the models with [Transformers.js](https://github.com/huggingface/transformers.js) on WebGPU, inside a web worker.

### Checking embeddings

Different hardware gives slightly different floating-point results, so results are never compared bit for bit.

- A task of 16 texts goes to two nodes. Their results **agree** when every text's vectors have a cosine similarity of at least 0.999.
- A task is **verified** when two nodes agree. Only verified results reach the job output, and only verified work earns credits.
- If two nodes disagree, a third breaks the tie. The node left out gets a **strike**. Three strikes ban it.

### Checking language-model output

Two honest machines can write different text, so agreement on the text itself would punish honest nodes. Instead:

1. **One node writes.** It follows the instruction for each text with greedy decoding (always the model's most likely next token) and returns the token ids.
2. **Two other nodes score the draft.** One pass of the model gives, for every token in the draft, how likely the model found it and how far it sat below the model's top choice. This costs a fraction of writing.
3. **The scores are numbers**, so they are verified by agreement like embeddings are.
4. **The draft is judged by the agreed scores.** If every token was the model's top choice, within a tolerance, the draft is accepted and the writer is paid. If not, the writer is struck and someone else writes it.

Nobody marks their own work, and a lazy checker cannot guess the scores: they are real numbers that depend on running the model.

### Trusted nodes and known-answer checks

Agreement cannot stop nodes that agree on a lie, and once work earns credits that lie pays. The fix is a node the operator runs and trusts, started with `/?trusted=1` on the coordinator machine (or with the operator key).

- A trusted node's answer is taken as correct. Any task it computes becomes a known-answer check on whoever else computed it.
- It goes first to **live tasks** that the least-proven nodes are working on. A node whose answer does not match is banned on the spot.
- With no live task to join, it **re-computes tasks that untrusted nodes already agreed on**, suspects first, in a random order. If they agreed on a wrong answer, they are banned, the credits they earned this session are taken back, and the published result is replaced. For a language job, a draft that was waved through is thrown out and written again.
- Nodes cannot tell which of their tasks are being checked.
- While a trusted node is online, a new node may pile up only 4 unchecked tasks. That allowance doubles with every check it passes.
- A draft written by a trusted node is accepted without scoring, and a trusted node's scores stand alone. That is why two nodes are enough for language jobs when one is trusted.

With no trusted node online the swarm still runs, on agreement alone, and the dashboard says so.

`--strict-pairing` never pairs two nodes from the same account or address. It is off by default because it would stop the tabs-on-one-machine demo from working.

### Credits and prices

| | Credits per text |
| --- | --- |
| Earned for embedding a text another node confirms | 1 |
| Earned for writing a language-model answer that passes its check | 6 |
| Earned for checking an answer another node wrote | 2 |
| Cost of an embedding job | 2, plus the fee |
| Cost of a language-model job | 10, plus the fee |

- An account is a random key made by the coordinator and kept in the donor's browser. There are no emails or passwords. Only a hash of each key is saved.
- A job that fails is refunded in full, fee included.
- The operator can queue jobs for free, from the coordinator's own machine or with `SWARM_API_KEY`. That is how the first credits enter circulation.

### What is public, and what is saved

- Anyone can list public jobs, read their texts, and download their results. An unlisted job can only be read with its owner's account key.
- Whatever a job's setting, the texts in a task are visible to the nodes that run it.
- Accounts, jobs, results and the record of credits sold are saved under `data/` (change with `--data`, or `--no-save` to keep nothing). A job that was still running at a restart is queued again from the start.

### API

| Request | Who | What |
| --- | --- | --- |
| `GET /api/state` | anyone | nodes, public jobs, top donors, operator income |
| `GET /api/jobs/:id` | anyone, or the owner if unlisted | a job's details |
| `GET /api/jobs/:id/texts` | same | its input texts |
| `GET /api/jobs/:id/download` | same | texts with results, one JSON object per line |
| `GET /api/jobs/:id/result` | same | raw float32 embeddings, or a JSON array of outputs |
| `POST /api/accounts` | anyone | make an account, returns its key |
| `GET /api/accounts/me` | `x-account-key` | balance |
| `GET /api/accounts/me/jobs` | `x-account-key` | that account's jobs, including unlisted ones |
| `POST /api/jobs` | `x-account-key`, or the operator | queue a job: `kind` is `embed` or `generate` |
| `POST /api/accounts/grant` | the operator | add purchased credits to an account |

## What has been tested

- `node --test` runs the coordinator over real HTTP with simulated nodes: 24 tests covering honest nodes with float noise, cheats, colluding pairs and rings, a trusted node, a node that vanishes, malformed results, auth, language jobs (written, checked, rejected, rewritten), earned and purchased credits, the fee, unlisted jobs, strict pairing, and a restart with saved state.
- All real-node runs were on one Apple M4 Mac with 16 GB of memory, in an embedded Chromium browser.
- **Embeddings:** a WebGPU tab and a CPU tab agreed on every task of several jobs, including one reached over HTTPS at the network address. A cheating tab was banned. Two colluding tabs got a fake job accepted; a trusted tab then re-checked it, banned both, took back their credits and replaced the results.
- **Language jobs, default 4B model (Qwen3-4B):** one trusted tab wrote four accurate one-sentence summaries as a real job in 34 seconds. Separately, the same model scored its own two drafts in 1.7 seconds against 22.6 seconds to write them. The honest drafts scored at most 0.16 below the model's top choice; a draft with one token swapped scored 35.
- **Language jobs, full write-and-check flow:** three WebGPU tabs running a small 360M model completed an eight-passage job in 4 seconds, each tab writing and checking in turn, with no strikes or disputes and credits paid as priced. The small model's summaries contained mistakes (an invented name, a wrong figure) that the 4B model did not make.

Not yet tested:

- The full write-and-check flow with two real nodes on the 4B model. Loading a second copy of it on this 16 GB Mac ended the test session, so it needs two machines.
- Nodes on different machines, other GPU vendors, other browsers, or anything over the public internet.
- Taking real payments.

## Limits you should know about

- **Not the best open models.** See "Which language model" above.
- **Language-model answers are short and one-shot.** Up to 256 tokens per text, one instruction per job, no conversation. Live chat needs a different design.
- **Score tolerances are measured on one machine.** With the 4B model at half precision, honest drafts scored up to 0.16 below the model's top choice, so the limit is set at 0.5. Different GPU vendors may differ more, and honest nodes would then be struck. The tolerances are settings for that reason (`--margin-tolerance`, `--score-tolerance`).
- **The default model is heavy.** It is a 2.8 GB download and wants several GB of GPU memory. One copy ran well on a 16 GB Mac; two copies in one browser did not.
- **Collusion is only caught while someone trusted is checking.** Without a trusted node online, nodes that agree on a lie are believed and paid. Credits they already spent are not recovered: their balance just goes negative.
- **One trusted node is a bottleneck and a single point of trust.**
- **Being caught costs a cheat very little.** Accounts are free, so a banned cheat can come back as a new node.
- **No payments.** Selling credits is a manual step until a payment provider is wired to the grant call.
- **Unlisted is not private.** Donor nodes see the texts they process.
- **Anyone with credits can publish text through it.** A public swarm would need limits and moderation.
- **Storage is plain files** read whole into memory on download.

## Where this could go

1. A native donor app, so machines with large GPUs can run the top open models.
2. Payments wired to credits, and credits that only become spendable once checked.
3. Several trusted nodes that also check each other, and spot-checking instead of checking everything once nodes are proven.
4. Live chat: streaming from one node with scoring after the fact.
5. A flagship public dataset that people would want to exist, built in the open by the swarm.

## Layout

| Path | What it is |
| --- | --- |
| `coordinator.mjs` | HTTP and HTTPS server, routes, prices, command line |
| `lib/swarm.mjs` | Scheduling, verification, language-task flow, strikes, re-checks |
| `lib/ledger.mjs` | Accounts, earned and purchased credits, operator income |
| `lib/store.mjs` | Saving accounts, jobs and results as files |
| `lib/certs.mjs` | Local HTTPS certificate |
| `public/index.html`, `app.js`, `embed-worker.js`, `account.js` | The donate page and the model worker |
| `public/submit.html`, `submit.js` | Queue a job with credits |
| `public/dashboard.html`, `dashboard.js` | Job board, donor board, live nodes, operator income |
| `submit.mjs` | Command-line client for operator jobs |
| `grant.mjs` | Add purchased credits to an account |
| `test/swarm.test.mjs` | Tests with simulated nodes |

## Licence

MIT. See [LICENSE](LICENSE).
