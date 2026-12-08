# <!-- name -->Honest Weights<!-- /name -->

![Honest computers disagree a little. A lie disagrees a lot. On a line of dots, the honest measurements sit together in a tight cluster near zero, and one dot, for an answer with a single word changed, sits far off on its own.](brand/social-card.png)

Run the same AI model on two different computers and the numbers never quite match. <!-- name -->Honest Weights<!-- /name --> is a public record of by how much, so that a computer that lies, or cuts corners, stands out. That margin is what lets strangers' computers check each other's AI work.

**[Measure your machine →](https://honestweights.github.io/honest-weights/measure.html)** Two minutes in a browser tab, a 182 MB download, nothing installed, and nothing sent unless you choose to. Measuring needs no account. Adding a row needs a GitHub account. A person reviews each row before it is added, and we aim to do that within 48 hours.

## The record so far

<!-- ledger:record -->
```text
 o
 o
oo
oo
ooo
ooo                                      X
+--+------+---------+---------+---------+----
0  3      10        20        30        40
```

Each `o` is one honest measurement, and `X` is the same answers with one word changed. The scale is how far the least likely word in an answer sat below the model's own first choice, in points of the model's own score. The twelve honest measurements landed between 0 and 1.75. The changed word landed at about 40.6. Anything up to 3 is accepted as honest.

Source: test qwen3-4b-q4-native-1, Qwen3 4B, 4-bit; 12 measurements, the latest on 2026-12-07. [CSV](public/records/qwen3-4b-q4-native-1.csv) · [every row](public/ledger.json) · [method](#how-it-works)

Six more measurements were made in a browser tab with smaller models. They are kept apart, because different tests cannot be compared.

Nobody has measured yet: a separate AMD graphics card, an Intel graphics chip, an Intel processor, a Qualcomm Snapdragon chip, a phone.
<!-- /ledger:record -->

[What works where](docs/devices.md) lists every device and browser tried, including the ones that failed.

## Where this is going

**The goal: every idle graphics card in the world, lent in a minute, running the best open AI models for anyone, with every answer checked in public by machines that didn't write it.**

What stands in the way isn't the hardware but trust, and the record is the first step. Right now: <!-- ledger:ladder -->In progress. On the record: graphics from three of the four makers (NVIDIA, AMD and Apple). Not yet: Intel. Rows sent in by people outside the project: four, with graphics from AMD.<!-- /ledger:ladder --> The swarm, the next step, is open as a public preview: [ask it a question or lend a computer](https://honestweights.github.io/honest-weights/), though Intel graphics are not on the record yet and its limits have not been re-checked across makers. The rest of the way is on the [Where this is going](https://honestweights.github.io/honest-weights/vision.html) page. There is no token and no coin.

## How it works

One computer writes an answer by always taking the model's most likely next word. Other computers re-score that answer word by word with their own copy of the model, and prove they really ran it by naming the runner-up word at each position. An answer only counts if the checkers agree that the model would have written it. The scoring is a known technique (it matches Token-DiFR, and Prime Intellect's TOPLOC checks hidden states in a similar way). What this project adds is checkers that are strangers themselves, and a public record of how far everyday machines disagree.

Known gaps, stated plainly: a draft just outside the honest limit is rewritten at no cost to its writer beyond a fading soft strike; a cheaper, more heavily compressed copy of the model is only flagged by a running average; and checkers' results are not sealed from collusion outside the system. The full method, how to run your own swarm, the tests and every known limit are in [the technical details](docs/technical.md).

## Help out

- **Got hardware we haven't measured?** See the [measurement wanted](https://github.com/honestweights/honest-weights/labels/measurement%20wanted) issues. It takes two minutes.
- **Want to write code?** See the [good first issues](https://github.com/honestweights/honest-weights/labels/good%20first%20issue) and [CONTRIBUTING.md](CONTRIBUTING.md).
- **Found a security problem?** See [SECURITY.md](SECURITY.md).

## Who made this

Built by one person, with heavy help from Claude, an AI model. The measurements are real runs on real machines, and each row in the record says where it came from.

### Related work

- [webgpu-bench](https://github.com/abhijitramesh/webgpu-bench), by abhijitramesh, benchmarks llama.cpp's WebGPU backend in browsers. It has a consistency mode, which compares a machine's graphics chip with its own processor.
- [LocalScore](https://localscore.ai), a Mozilla Builders project, measures how fast language models run on your hardware and keeps a public database of results.

<!-- name -->Honest Weights<!-- /name --> asks a different question: not how fast, and not one machine against itself, but how far different machines' numbers sit from each other. It is a public record across chip makers, and every row is sent in and checked in public.

## Licence

Copyright (C) 2026 the gpu-swarm authors.

This program is free software: you can redistribute it and modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. It comes with no warranty. See [LICENSE](LICENSE) for the full text.

In plain terms: you may use, change and share this freely. If you run a changed version as a service that other people use over a network, you must make your changed source available to them. Every running coordinator links to its source at `/source`; if you run a modified one, start it with `--source-url` pointing at your version.

Versions published before 7 December 2026 were released under the MIT licence and remain available under it. If the AGPL does not suit your organisation, open an issue to ask about a commercial licence.
