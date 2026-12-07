# Vision page copy: proof check and diagnosis (Website Copywriting & Positioning: copy-proof-check, then copy-diagnose)

**Copy:** `review/vision-draft.md`, the draft for `public/vision.html`.
**Evidence supplied:** `public/ledger.json` (the record); `README.md` ("What has been tested", "Public swarms and private pools"); `/Users/paddy/moonshots/VISION.md`.
This is an evidence check against those files only. Nothing was looked up.

## Proof check

**Verdict:** the draft is supported by the evidence, except for **one sentence that needs evidence** and **one absolute that should be narrowed**. Both are fixed in the built page. The claims VISION.md makes and the draft had already left out are listed at the end.

| Claim in the draft | Status | Evidence, or the supported wording |
|---|---|---|
| "Graphics cards in homes, labs and offices spend much of the day doing nothing." | **Needs evidence** | VISION.md says "most of it sits idle most of the day", with no source. It needs a usage study (share of hours idle, which machines, when measured). **Rewrite, stating the idea rather than a fact:** "The idea is simple: a graphics card that would otherwise sit unused could do useful AI work while its owner is away." |
| "Pooled, they could run open AI models for anyone…, owned by no one." | Backed, as an aim ("could") | VISION.md, "The goal". |
| "What stands in the way isn't the hardware. It's trust." | Backed, as the project's stated view | VISION.md: "The reason it hasn't happened isn't the hardware. It's trust." Presented as reasoning, not a measured fact. Keep. |
| "Without a way to check, a volunteer network has two choices: believe everyone, or pay people to behave." | **Stronger than the evidence** (an absolute "two choices") | **Narrow:** "Without a way to check, a volunteer network has to believe everyone, or pay people to behave." |
| "machines that didn't write an answer can check it" | Backed | README, "Checking language-model output": "Nobody marks their own work." |
| Rung 1, "Graphics from 1 of 4 makers on the record: Apple. Not yet: NVIDIA, AMD, Intel. Rows sent in by people outside the project: none yet." | Backed (generated) | `ledger.json`: Apple GPU rows exist (Apple M4, M1 virtual, M2 Pro virtual). `wanted` lists NVIDIA, AMD and Intel graphics. Every row's `source.type` is `maintainer` or `ci`, none is `issue`. **This must stay generated, not typed.** |
| Rung 2, "Browser tabs and the native app have written and checked real jobs on one Mac." | Backed | README: "three WebGPU tabs… completed an eight-passage job"; "three native nodes… completed a 16-passage job". "All real-node runs were on one Apple M4 Mac". |
| Rung 2's opening conditions | Backed | VISION.md, "Rung 2 opens on evidence, not a date". |
| Rung 3, "private-pool settings exist in the code (granted credits, an operator fee, unlisted jobs). Taking payments is not built." | Backed | README, "Public swarms and private pools", and "Taking actual payments is not built." |
| Rungs 4 and 5, "an open research problem" | Backed, as VISION.md's characterisation | VISION.md: "Rungs 4 and 5 are open research problems." The draft deliberately does **not** repeat "Nobody has solved them". See below. |
| "Each rung has to be real, and checkable by anyone, before the next one begins." | Backed | VISION.md, "The ladder". |
| "the code under the AGPL, the record as data, and the method… anyone could carry the work on" | Backed | LICENSE (AGPL-3.0), `public/ledger.json` and the CSVs, VISION.md rule 4. |
| Rung 5, "The largest pool of AI computing anywhere" | Backed, **as the description of a goal**, not as a fact | VISION.md. The page must frame it as what the rung *means*, with the status "Not started", never as a claim. Tone rule: "the goal is…". |

**VISION.md claims the draft left out** (they would need evidence before going on a page):
- "The world's gaming PCs and laptops together hold more AI computing power than any single company's data centres." This needs a dated, sourced estimate of both sides.
- "Every volunteer-AI project so far has stalled on that, or turned into a token scheme." This needs a named survey of such projects. As written it's an absolute about others.
- "Nobody has solved them." This needs a literature check. Splitting a model across volunteers' machines has been demonstrated before (Petals), so at least rung 4's "split" half has prior art. The open part is checking every answer.
- "the one piece nobody else has". This needs a comparison. The page says "the piece everything else rests on" instead.

## Diagnosis (copy-diagnose)

- **Positioning:** clear. The reader is someone who has seen the record and asks "why does this matter?". The page answers in its first screen: the goal sentence, then why trust is the obstacle.
- **Message order:** right. Goal → the obstacle → the ladder → what is open → one action. The action ("Measure this machine") ties the far goal to the one thing a visitor can do today for rung 1. That is the strongest line on the page for conversion. Keep it as the page's only ink button.
- **Wording:** plain and short. Two fixes:
  - Use the same three labels on every rung ("What it means", "Reached when", "Where it stands"). The draft mixed an unlabelled description with "Now:".
  - Say "Where it stands" rather than "Now", so the status reads as a report.
- **Urgency:** none, which is right. No waitlist, no countdown, no "join".
- **Tone rule (VISION.md):** passes. There is no "we are building"; the goal is introduced as "The goal:". The status words are plain: *In progress*, *Not started*.

## Addendum: VISION.md was made precise while this ran

The main session updated VISION.md, citing `reports/Technical frontier for Honest Weights.md`. The page now uses its sourced wording, which settles three of the four claims listed above:
- Rung 4: "Petals served a 176-billion-parameter model from volunteers' graphics cards in 2023 without checking the answers". The report cites the NeurIPS 2023 paper (BLOOM-176B on 14 volunteer servers, no checking). "Prime Intellect *says* it checked a model split across untrusted graphics cards in 2025, on its own network": the report marks this as blog-only, so the page keeps "says". "Nobody has yet served a split model from volunteers' everyday machines with every answer checked in public" is the report's finding that "the verified-plus-volunteer-plus-consumer cell is empty". It's backed by that report as of December 2026.
- Why trust: "Researchers have measured this on data-centre graphics cards; this record does it in public, for the machines people actually own." The report finds TOPLOC, DiFR and LOGIC tolerances come from A100, H100, H200 and RTX 4090, and none covers Apple M-series, x86 or ARM CPUs, or GGUF 4-bit. The page doesn't say "nobody else", only what this record does.
- "A crude lie stands out at once" (not "a lie"), after the report's finding that a writer can steer within the 3-nat limit.

Still left off the page: "gaming PCs and laptops together hold more AI computing power than any single company's data centres". The report doesn't cover it.
