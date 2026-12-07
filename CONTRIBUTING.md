# Contributing

The most useful thing you can do takes a few minutes and needs no code: measure a machine nobody has measured yet.

## Measure your hardware

The project's claim is that honest computers give answers close enough to check each other, and that a tampered answer stands out. That claim is only as good as the range of hardware it has been tested on. The ledger lists what has been measured and what is still missing.

**With the native app** (a larger model, and the more valuable result):

```bash
git clone https://github.com/patrickballard/gpu-swarm
cd gpu-swarm/native
npm install
node crosscheck.mjs
```

It downloads a 2.5 GB model file, takes a minute or two, and prints a line starting with `RESULT`. Open a new issue with the "Add a measurement to the ledger" form and paste that line.

**In a browser:** a measuring page that does the same with a small model (a 182 MB download) and fills the form in for you is being built. Its engine is in `public/crosscheck-engine.js`.

Either way, nothing is sent until you submit the form yourself, and a maintainer reads each submission before it is listed.

A result that does **not** agree with the reference is as welcome as one that does. It means the limits need work, and that is worth knowing.

## Changing the code

- **Set-up:** Node 22 or newer. The coordinator has no dependencies and must stay that way. The native app's dependencies live in `native/`.
- **Tests:** `node --test` from the repository root. Every change that alters behaviour needs a test, and all of them must pass.
- **Style:** plain JavaScript modules, no build step, comments that explain why. Pages are static files that must work with relative links from any folder.
- **Words:** say what was actually run and what was not. No claim in the README or on a page may go beyond what has been tested.
- **Scope:** open an issue before starting anything large, so effort is not wasted on something that will not be merged.

If you add a measurement by hand, put it in `results/`, run `node scripts/build-ledger.mjs`, and commit both the result and `public/ledger.json`.

## Licence of contributions

The project is licensed under the GNU Affero General Public License, version 3. By submitting a contribution you agree that:

1. you wrote it, or otherwise have the right to submit it;
2. it is licensed to everyone under the GNU Affero General Public License, version 3; and
3. you also grant the project's maintainer a perpetual, worldwide, royalty-free licence to use, modify and distribute your contribution under other licence terms, including commercial ones.

The third point exists so that the project can offer commercial licences to organisations that cannot use the AGPL, which is how it may come to pay for itself. Your contribution always remains available to everyone under the AGPL as well. If you are not comfortable with that, say so in your pull request and it can be discussed before any code is merged.

Submitting a measurement is not a code contribution; you are only agreeing that the numbers and the hardware name may be listed publicly.

## Conduct

Be straightforward and kind. Disagree about the work, not the person. The maintainer may remove anything that makes the project unpleasant to take part in.
