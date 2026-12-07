# <!-- name -->Honest Weights<!-- /name -->

![Honest computers disagree a little. A lie disagrees a lot. On a line of dots, the honest measurements sit together in a tight cluster near zero, and one dot, for an answer with a single word changed, sits far off on its own.](brand/social-card.png)

Run the same AI model on different machines and the numbers never quite match. <!-- name -->Honest Weights<!-- /name --> is the public record of by how much, so that a dishonest machine stands out. That gap is what lets strangers' computers check each other's AI work, and this repository also holds a working swarm that does exactly that.

Early days: no NVIDIA or AMD card has been measured yet. There is no token and no coin, and nothing here is bought, sold or cashed out. "<!-- name -->Honest Weights<!-- /name -->" is the display name; the repository, its packages and its folders are still called `gpu-swarm`.

Built by one person, with heavy help from Claude, an AI model. See "Who made this" for that and for related work.

## Where this is going

**The goal: every idle graphics card in the world, lent in a minute, running the best open AI models for anyone, with every answer checked in public by machines that didn't write it.**

That is a long way from here. What stands in the way isn't the hardware but trust: you can't hand work to a stranger's machine if you can't tell whether it did the work honestly. The record below is the first step, because once you know how far honest machines disagree, a crude lie stands out at once, and subtler ones can be counted. Five rungs, each a goal until it is reached:

1. **The record.** <!-- ledger:ladder -->In progress. On the record: graphics from two of the four makers (NVIDIA and Apple). Not yet: AMD and Intel. Rows sent in by people outside the project: one, with graphics from none of the four makers.<!-- /ledger:ladder -->
2. **The swarm.** Not started. Lend a graphics card from a browser tab or a small app, and machines that didn't write each answer check it. The software runs on one Mac today. It opens to the public on evidence, not on a date, starting with NVIDIA, AMD and Intel graphics on the record.
3. **Pools that pay for it.** Not started. Labs and studios pool their own machines and pay for team features, which keeps the public swarm free. No token, no ads, no selling of data.
4. **Models bigger than any one machine.** Not started. An open research problem: Petals served a huge model from volunteers' cards without checking the answers, and Prime Intellect says it checked a split model on its own network, but nobody has yet done both on volunteers' everyday machines.
5. **The world's open AI computer.** Not started. An open research problem, resting on every rung below it.

The evidence for each rung is on the site's [Where this is going](public/vision.html) page.

## The record so far

<!-- ledger:record -->
```text
 o
oo
oo
ooo
ooo                                      X
+--+------+---------+---------+---------+----
0  3      10        20        30        40
```

Each `o` is one honest measurement, and `X` is the same answers with one word changed. The scale is how far the least likely word in an answer sat below the model's own first choice, in points of the model's own score. The eleven honest measurements landed between 0 and 1.75. The changed word landed at about 40.6. Anything up to 3 is accepted as honest.

Source: test qwen3-4b-q4-native-1, Qwen3 4B, 4-bit; 11 measurements, the latest on 2026-12-07. [CSV](public/records/qwen3-4b-q4-native-1.csv) · [every row](public/ledger.json) · [method](#how-it-works)

Four more measurements were made in a browser tab with a much smaller model. They are kept apart, because the two tests cannot be compared.

Nobody has measured yet: an AMD graphics card, an Intel graphics chip, an Intel processor, a Qualcomm Snapdragon chip, a phone.
<!-- /ledger:record -->

## Measure your machine

This is the most useful thing anyone can do for the project. Measuring needs no account. Adding a row needs a GitHub account. A person reviews each row before it is added, and we aim to do that within 48 hours.

**In a browser tab.** Start the site (see "Try it") and open `/measure.html`. It shows the cost before it starts: a 182 MB download, then a short run. On the one machine it has been timed on, an Apple M4, the run took 3 seconds on the graphics chip and 32 on the processor.

**From the command line**, with the larger model, which is a 2.5 GB download:

```bash
cd native && npm install && node crosscheck.mjs
```

Either way you see your result straight away. Nothing is sent anywhere unless you send it: the page fills in a GitHub issue, and you press submit yourself.

[What works where](docs/devices.md) lists every device and browser tried so far, including the ones that failed (an iPhone runs out of memory; an iPad Air does not).

## What comes next: a swarm that does real work

The same checking, applied to work people want done. Open a browser tab, or run the native app, and your graphics card writes answers for other people's jobs and checks answers that other machines wrote. You get credits for work another machine has confirmed, and spend them on a job of your own. No volunteer's machine is trusted, including yours: every result is checked by other nodes before it counts, and nodes the operator runs audit the checkers.

It runs two kinds of batch job:

- **Language-model jobs.** An open language model follows your instruction for every text: summarise, classify, label, extract, translate.
- **Embedding jobs.** Each text becomes a vector for search or clustering.

## Public swarms and private pools

A **public swarm** has no paid features. Credits cannot be bought or cashed out, there is no fee, and every job is public, because the machines doing the work belong to strangers who can read it. There is no token and no coin.

A **private pool** (`--private-pool`) is for machines you control, such as a lab's or a studio's. Only there does it make sense to keep a job unlisted, so that is where the paid levers live:

| Lever | How it works |
| --- | --- |
| **Grant credits** | `node grant.mjs <account id> <credits>` adds credits to an account, for a team that allocates or sells usage. |
| **Operator fee** | A job can cost more than the nodes are paid for it (`--fee`, 10% by default). |
| **Unlisted jobs** | A job kept off the board and readable only by its owner, paid for with granted credits. |

Taking actual payments is not built.

## Try it

Needs Node 20 or newer and a browser with WebGPU. Nothing to install.

```bash
node coordinator.mjs
```

`http://localhost:8787/` is the front page with the record, and `http://localhost:8787/measure.html` measures this machine. To run a swarm on this one computer:

1. Open `http://localhost:8787/?trusted=1` and press **Start lending**. Tick **Also run the language model** (a 2.8 GB download).
2. Open `http://localhost:8787/donate` in a second tab and do the same.
3. Open `http://localhost:8787/dashboard` and press **Seed a language job**. Both tabs are credited.
4. Open `http://localhost:8787/submit` and spend those credits on a job of your own.

Language jobs need either three nodes, or two if one is trusted (see below). Embedding jobs need two of any kind.

From the command line, the operator can queue a free embedding job, one text per line:

```bash
node submit.mjs texts.txt --out embeddings.jsonl
```

Add `?cpu=1` to a tab to force the CPU path instead of WebGPU, and `?llm=1` to tick the language-model box for you.

### The native app

A browser tab can hold a model of about 4 billion parameters. The native app has no such ceiling: it runs the largest model in the swarm's catalogue that fits the machine.

```bash
cd native && npm install
node node.mjs --url http://localhost:8787
```

- It detects the GPU and memory, picks a model, downloads its weight file once into `~/.gpu-swarm/models`, and checks the file's SHA-256 against the catalogue before using it.
- `node node.mjs --list` shows the swarm's models and which fit this machine, without joining.
- `--model <id>` picks a model yourself. `--share 0.5` rests as long as it works. It pauses on battery power unless told `--keep-on-battery` (macOS only so far).
- `--trusted` joins as a trusted node, on the coordinator's machine or with `SWARM_API_KEY` set.
- Your account key is kept in `~/.gpu-swarm/accounts.json`.
- It is built on [node-llama-cpp](https://github.com/withcatai/node-llama-cpp). On Apple silicon, `--cpu` makes that library compile llama.cpp on first use, which needs Xcode's command-line tools.
- To reach a coordinator that uses a mkcert certificate, set `NODE_EXTRA_CA_CERTS` to mkcert's `rootCA.pem`.

### Does your machine agree with everyone else's?

Nodes on different hardware only work together if their scores for the same text are close. This command measures that for your machine. It needs no coordinator:

```bash
cd native && npm install && node crosscheck.mjs
```

It downloads the 4B model (2.5 GB), re-scores a set of reference drafts recorded on an Apple M4's GPU (`native/crosscheck.json`), and prints how far your machine is from that reference, ending in a `RESULT` line. If your hardware is not in the table under "What has been tested", please open an issue with that line: every new GPU measured makes the limits safer for everyone. A free Google Colab notebook with a GPU is one way to try it on an NVIDIA card.

The same check runs on GitHub's Linux, Windows and Mac machines from the "Cross-machine check" workflow.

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

## Which language models

A swarm offers a catalogue of models (`lib/catalogue.mjs`, or your own with `--catalogue file.json`). Two nodes can only check each other if they run the same weights, so every entry pins one exact file by checksum. A job names a model, or asks for the best available and gets the largest one that enough nodes can serve right now.

| Model | Runs in | Download | Fits roughly | Run here? |
| --- | --- | --- | --- | --- |
| Qwen3 4B (browser) | a browser tab | 2.8 GB | a GPU with 6 GB | yes |
| Qwen3 4B | native app | 2.5 GB | 8 GB GPU, 8 GB Mac | yes |
| Qwen3 8B | native app | 5.0 GB | 8 GB GPU, 16 GB Mac | writing only |
| Qwen3 14B | native app | 9.0 GB | 12 to 16 GB GPU, 24 GB Mac | no |
| Qwen3 32B | native app | 19.8 GB | 24 GB GPU, 48 GB Mac | no |

Be clear about the ceiling. What a swarm can run is set by the hardware lent to it. The largest open models, at 70 to 120 billion parameters and more, need 48 to 80 GB of GPU memory, which very few single machines have. Adding one to the catalogue is a few lines; having donors who can run it is the hard part. Only the entries marked "yes" have been run by this project; the others are listed with their real files and checksums but are untested.

## How it works

- **Coordinator** (`coordinator.mjs`, `lib/`): a dependency-free Node server. It splits jobs into tasks, hands them to nodes over HTTP long-polling, checks what comes back, pays credits, and publishes results.
- **Node** (`public/`): a web page that runs the models with [Transformers.js](https://github.com/huggingface/transformers.js) on WebGPU, inside a web worker.

### Checking embeddings

Different hardware gives slightly different floating-point results, so results are never compared bit for bit.

- A task of 16 texts goes to two nodes. Their results **agree** when every text's vectors have a cosine similarity of at least 0.999.
- A task is **verified** when two nodes agree. Only verified results reach the job output, and credits are recorded only for verified work.
- If two nodes disagree, a third breaks the tie. The node left out gets a **strike**. Three strikes ban it.

### Checking language-model output

Two honest machines can write different text, so agreement on the text itself would punish honest nodes. Instead:

1. **One node writes.** It follows the instruction for each text with greedy decoding (always the model's most likely next token) and returns the token ids.
2. **Two other nodes score the draft.** One pass of the model gives, for every token in the draft, how likely the model found it, how far it sat below the model's top choice, and which token the model would have picked instead (the runner-up). This costs a fraction of writing.
3. **The checkers must agree with each other.** Their scores have to be close and they have to name the same runner-up for at least 80% of tokens.
4. **The draft is judged by the agreed scores.** If every token was the model's top choice, within a limit, the draft is accepted and the writer is paid. If not, someone else writes it.

Nobody marks their own work. The runner-up token makes lazy checking harder: the model is sure of most tokens, so "everything scored perfectly" is usually nearly right, but the runner-up is hard to name without running the model. We have not yet measured how often a much smaller model from the same family guesses it; that test is planned, and checkers' results are not yet sealed from each other.

The scoring itself is a known technique: at temperature 0 our margin is the score used by Token-DiFR ([Karvonen et al., ICML 2026](https://arxiv.org/abs/2511.20621)), and Prime Intellect's [TOPLOC](https://arxiv.org/abs/2501.16007) checks hidden states in a similar single pass. What this project adds is checkers that are themselves untrusted and must agree with each other, and a public record of how far everyday machines disagree.

**How far honest machines differ.** Drafts written by Qwen3 4B on an Apple M4's GPU were re-scored on other machines with `native/crosscheck.mjs`. Every measurement is in the record: drawn under "The record so far" above, as a table on the front page, and as data in `public/ledger.json` and each test's CSV, all generated from `results/`. Honest machines wrote about a third of the answers word for word differently, which is why text is never compared.

The limits follow from the record. A draft is accepted if no token is more than 3 below the top choice. Between 3 and 10 it is written again and nobody is blamed, because that could still be honest rounding. Beyond 10 it counts against the writer. Two checkers agree if no score differs by more than 4. Within the limit of 3, a dishonest writer can pick, at any position, a token the model rated at least about 5% as likely as its top choice, and nothing yet limits how many positions it does this at. That can change wording, and at a decision point such as yes or no it can change the meaning. Honest machines differ only at near-ties, so we plan to cap how many tokens may differ from the top choice. Until then, treat this as a known gap.

The browser model uses the same limits, but it has only been measured against itself on one GPU (0.16 for an honest draft, 35 for a swapped token). Browser and native nodes never check each other, because they run different weight files. The browser model has no measurements on any other hardware yet, so its limits are a guess.

### Trusted nodes and known-answer checks

Agreement cannot stop nodes that agree on a lie, and once work is credited that lie pays. The fix is a node the operator runs and trusts, started with `/?trusted=1` on the coordinator machine (or with the operator key).

- A trusted node's answer is taken as correct. Any task it computes becomes a known-answer check on whoever else computed it.
- It goes first to **live tasks** that the least-proven nodes are working on. A node whose answer does not match is banned on the spot.
- With no live task to join, it **re-computes tasks that untrusted nodes already agreed on**, suspects first, in a random order. If they agreed on a wrong answer, they are banned, the credits they received this session are taken back, and the published result is replaced. For a language job, a draft that was waved through is thrown out and written again.
- Nodes cannot tell which of their tasks are being checked.
- While a trusted node is online, a new node may pile up only 4 unchecked tasks. That allowance doubles with every check it passes.
- A draft written by a trusted node is accepted without scoring, and a trusted node's scores stand alone. That is why two nodes are enough for language jobs when one is trusted.

With no trusted node online the swarm still runs, on agreement alone, and the dashboard says so.

`--strict-pairing` never pairs two nodes from the same account or address. It is off by default because it would stop the tabs-on-one-machine demo from working.

### Credits and prices

| | Credits per text |
| --- | --- |
| Received for embedding a text another node confirms | 1 |
| Received for writing a language-model answer that passes its check | 6 on a 4B model, rising to 44 on a 32B |
| Received for checking an answer another node wrote | 2 on a 4B model, rising to 15 on a 32B |
| Cost of an embedding job | 2, plus the fee |
| Cost of a language-model job | one writer plus two checkers, plus the fee: 11 on a 4B model |

- An account is a random key made by the coordinator and kept in the lender's browser. There are no emails or passwords. Only a hash of each key is saved.
- A job that fails is refunded in full, fee included.
- The operator can queue jobs for free, from the coordinator's own machine or with `SWARM_API_KEY`. That is how the first credits enter circulation.

### What is public, and what is saved

- Anyone can list public jobs, read their texts, and download their results. An unlisted job can only be read with its owner's account key.
- Whatever a job's setting, the texts in a task are visible to the nodes that run it.
- Accounts, jobs, results and the record of credits sold are saved under `data/` (change with `--data`, or `--no-save` to keep nothing). A job that was still running at a restart is queued again from the start.

### API

| Request | Who | What |
| --- | --- | --- |
| `GET /api/state` | anyone | nodes, public jobs, who has lent most, and in a private pool the operator's income |
| `GET /api/jobs/:id` | anyone, or the owner if unlisted | a job's details |
| `GET /api/jobs/:id/texts` | same | its input texts |
| `GET /api/jobs/:id/download` | same | texts with results, one JSON object per line |
| `GET /api/jobs/:id/result` | same | raw float32 embeddings, or a JSON array of outputs |
| `POST /api/accounts` | anyone | make an account, returns its key |
| `GET /api/accounts/me` | `x-account-key` | balance |
| `GET /api/accounts/me/jobs` | `x-account-key` | that account's jobs, including unlisted ones |
| `GET /api/config` | anyone | the model catalogue with prices, and how many nodes hold each model |
| `POST /api/jobs` | `x-account-key`, or the operator | queue a job: `kind` is `embed` or `generate`, and `model` is a catalogue id or `best` |
| `POST /api/accounts/grant` | the operator | add purchased credits to an account |

## What has been tested

- `node --test` runs the coordinator over real HTTP with simulated nodes, with tests covering a lazy checker, a draft just outside the limit, routing by model, model prices, "best available", honest nodes with float noise, cheats, colluding pairs and rings, a trusted node, a node that vanishes, malformed results, auth, language jobs (written, checked, rejected, rewritten), received and purchased credits, the fee, unlisted jobs, strict pairing, and a restart with saved state.
- All real-node runs were on one Apple M4 Mac with 16 GB of memory, in an embedded Chromium browser.
- **Embeddings:** a WebGPU tab and a CPU tab agreed on every task of several jobs, including one reached over HTTPS at the network address. A cheating tab was banned. Two colluding tabs got a fake job accepted; a trusted tab then re-checked it, banned both, took back their credits and replaced the results.
- **Language jobs, default 4B model (Qwen3-4B):** one trusted tab wrote four accurate one-sentence summaries as a real job in 34 seconds. Separately, the same model scored its own two drafts in 1.7 seconds against 22.6 seconds to write them. The honest drafts scored at most 0.16 below the model's top choice; a draft with one token swapped scored 35.
- **Language jobs, full write-and-check flow:** three WebGPU tabs running a small 360M model completed an eight-passage job in 4 seconds, each tab writing and checking in turn, with no strikes or disputes and credits paid as priced. The small model's summaries contained mistakes (an invented name, a wrong figure) that the 4B model did not make.

- **Native app, Qwen3 4B:** three native nodes (a trusted one and a volunteer on the GPU, and a volunteer on the CPU) completed a 16-passage job in 25 seconds with accurate summaries, no strikes and no disputes. Every node both wrote and checked, including a draft written on the CPU and checked on the GPU. Natively the model wrote four summaries in 4.9 seconds and checked them in 2.4, against 34 seconds to write four in a browser tab.
- **Native app, Qwen3 8B:** a single trusted node chose the 8B model by itself on this 16 GB Mac, verified the file's checksum, and completed an eight-passage "best available" job in 45 seconds with accurate summaries. Checking between two nodes was not run on the 8B model.
- **Browser tabs after the catalogue change:** three tabs on a small model completed a language job in 4 seconds, and the submit page and job board showed models, prices and node counts correctly.

- **Other machines:** the cross-check ran on GitHub's Linux (AMD and ARM), Windows and macOS machines. All four agreed with the reference within the limits (table above), and the native app's installer and model downloader worked on Linux and Windows.
- **Measuring in a browser tab:** on the same Mac, with a 135M model, the graphics chip matched the reference exactly and the processor came within 0.0001. The run took 3 seconds on the graphics chip and 32 on the processor, after a 182 MB download. The page was also tried with scripts off, with the processor chosen by hand, and with two deliberately broken copies to see how it fails.

Not yet tested:

- The full write-and-check flow with two real nodes on the 4B model. Loading a second copy of it on this 16 GB Mac ended the test session, so it needs two machines.
- NVIDIA and AMD graphics cards, and Intel processors. `native/crosscheck.mjs` exists so anyone with one can measure it.
- A swarm with nodes on different machines talking to one coordinator, other browsers, or anything over the public internet.
- Taking real payments.
- The electricity figures on a machine with a separate graphics card. The lending and measuring pages guess what kind of computer they are on from the graphics name the browser reports, and that guess has only been seen on an Apple M4. The figures themselves are published power ratings, not measurements.

## Limits you should know about

- **The top models need lenders with big machines.** See "Which language models" above. Catalogue entries above 8B are untested.
- **Installing a program is a bigger ask than opening a tab.** The native app is unsigned and runs from source.
- **Language-model answers are short and one-shot.** Up to 256 tokens per text, one instruction per job, no conversation. Live chat needs a different design.
- **The limits come from seven machines and 225 tokens, all of them drafts written on one Apple M4.** No NVIDIA or AMD graphics card and no Intel processor is among them. A machine that differs more would have its drafts rewritten, and beyond 10 would be struck. Each catalogue entry can carry its own limits for that reason.
- **A writer can steer within the limit at any number of positions** (see "Checking language-model output").
- **A cheaper copy of the model, such as a more heavily quantised one, would usually pass.** Catching it needs an average over many tokens, which is not built.
- **A draft between 3 and 10 is rewritten at no cost to its writer,** so a lazy writer loses nothing by trying.
- **Checkers' results are not sealed,** so one checker could copy the other.
- **The browser model is heavy.** It is a 2.8 GB download and wants several GB of GPU memory. One copy ran well on a 16 GB Mac; two copies in one browser did not.
- **One account per machine and coordinator** for the native app: every native node started on a machine shares its saved key.
- **Collusion is only caught while someone trusted is checking.** Without a trusted node online, nodes that agree on a lie are believed and paid. Credits they already spent are not recovered: their balance just goes negative.
- **One trusted node is a bottleneck and a single point of trust.**
- **Being caught costs a cheat very little.** Accounts are free, so a banned cheat can come back as a new node.
- **No payments.** Selling credits is a manual step until a payment provider is wired to the grant call.
- **Unlisted is not private.** The nodes doing the work see the texts they process.
- **Anyone with credits can publish text through it.** A public swarm would need limits and moderation.
- **Storage is plain files** read whole into memory on download.

## Where this could go

1. A signed, one-click desktop version of the native app, and checks across GPU vendors.
2. Payments wired to credits, and credits that only become spendable once checked.
3. Several trusted nodes that also check each other, and spot-checking instead of checking everything once nodes are proven.
4. Live chat: streaming from one node with scoring after the fact.
5. A flagship public dataset that people would want to exist, built in the open by the swarm.

## Layout

| Path | What it is |
| --- | --- |
| `coordinator.mjs` | HTTP and HTTPS server, routes, prices, command line |
| `lib/swarm.mjs` | Scheduling, verification, language-task flow, strikes, re-checks |
| `lib/catalogue.mjs` | The language models on offer: exact files, memory needs, pay, tolerances |
| `lib/ledger.mjs` | Accounts, credits received and granted, and in a private pool the operator's fee |
| `lib/store.mjs` | Saving accounts, jobs and results as files |
| `lib/certs.mjs` | Local HTTPS certificate |
| `public/index.html`, `ledger.js`, `ledger-view.js`, `ledger.json` | The front page and the record it shows |
| `public/measure.html`, `measure.js`, `crosscheck-engine.js`, `crosscheck-worker.js`, `crosscheck-reference.json` | Measuring this machine in a browser tab |
| `public/cost.js`, `lending-cost.js` | Rough electricity figures, shown before anything starts |
| `public/donate.html`, `app.js`, `embed-worker.js`, `account.js` | The lending page (`/donate`) and the model worker |
| `public/style.css`, `site.js`, `fonts/` | The shared stylesheet, the light and dark switch, and the typefaces with their licences |
| `brand/` | The brand as built (`README.md`), the mark, and the social card with the script that draws it |
| `public/submit.html`, `submit.js` | Queue a job with credits |
| `public/dashboard.html`, `dashboard.js` | The board: jobs, who has lent most, live nodes |
| `submit.mjs` | Command-line client for operator jobs |
| `grant.mjs` | Add purchased credits to an account |
| `native/node.mjs`, `engine.mjs`, `models.mjs` | The native app: joins the swarm, runs the model, picks and fetches a model |
| `native/crosscheck.mjs`, `crosscheck.json` | Measures how far a machine's scores are from the recorded reference |
| `test/swarm.test.mjs` | Tests with simulated nodes |

## Notes for maintainers

- **After adding or changing a file in `results/`**, run `node scripts/build-ledger.mjs`. It rewrites `public/ledger.json`, the record inside `public/index.html`, each test's CSV in `public/records/`, the figures under "The record so far" in this README, and `brand/social-card.svg`. The tests fail if any of them is out of date, and say which.
- **The picture people share, `brand/social-card.png`, is not made automatically**, because drawing it needs a browser and the project has no dependencies. When the script says the card changed, make the picture again from the repository's root. With Chrome installed:

  ```bash
  chrome --headless --window-size=1280,640 --allow-file-access-from-files --screenshot=brand/social-card.png brand/social-card.svg
  ```

  On a Mac, `chrome` is `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. Look at the picture afterwards: the fonts must have loaded.
- **The display name** is decided in one place, `brand/name.mjs`. Change it there and run `node scripts/build-ledger.mjs`: the script writes it into `public/style.css`, which every page reads, between the `name` comments in this README, `brand/README.md` and the front page, and into the social card. The picture of the card then has to be made again, as above. The repository, package and folder names are separate and do not change.

## Who made this

Built by one person, with heavy help from Claude, an AI model. Claude wrote much of the code and much of the text in this repository. The measurements are real runs on real machines, and each row in the record says where it came from.

### Related work

- [webgpu-bench](https://github.com/abhijitramesh/webgpu-bench), by abhijitramesh, benchmarks llama.cpp's WebGPU backend in browsers. It has a consistency mode, which compares a machine's graphics chip with its own processor.
- [LocalScore](https://localscore.ai), a Mozilla Builders project, measures how fast language models run on your hardware and keeps a public database of results.

<!-- name -->Honest Weights<!-- /name --> asks a different question: not how fast, and not one machine against itself, but how far different machines' numbers sit from each other. It is a public record across chip makers, and every row is sent in and checked in public.

## Licence

Copyright (C) 2026 the gpu-swarm authors.

This program is free software: you can redistribute it and modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. It comes with no warranty. See [LICENSE](LICENSE) for the full text.

In plain terms: you may use, change and share this freely. If you run a changed version as a service that other people use over a network, you must make your changed source available to them. Every running coordinator links to its source at `/source`; if you run a modified one, start it with `--source-url` pointing at your version.

Versions published before 7 December 2026 were released under the MIT licence and remain available under it. If the AGPL does not suit your organisation, open an issue to ask about a commercial licence.
