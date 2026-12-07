# Contributing

The most useful thing you can do takes a few minutes and needs no code: measure a machine nobody has measured yet.

## Measure your hardware

The project's claim is that honest computers give answers close enough to check each other, and that a tampered answer stands out. That claim is only as good as the range of hardware it has been tested on. The ledger lists what has been measured and what is still missing.

**With the native app** (a larger model, and the more valuable result):

```bash
git clone https://github.com/honestweights/honest-weights
cd honest-weights/native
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

The project is licensed under the GNU Affero General Public License, version 3, and its code will stay under the AGPL.

Contributions use the [Developer Certificate of Origin](https://developercertificate.org/) (DCO), the same simple sign-off used by the Linux kernel and many other projects. Add a `Signed-off-by` line to each commit (`git commit -s` does it for you). It certifies that you wrote the change, or otherwise have the right to submit it, under the project's licence. There is nothing else to sign, and nobody gets the right to relicense your work under other terms.

Submitting a measurement is not a code contribution; you are only agreeing that the numbers and the hardware name may be listed publicly, under the same open terms as the rest of the record.

## AI-assisted work

Much of this project was written with help from Claude, an AI model, and the README says so. The same rule applies to everyone, including the maintainer: say in your pull request when AI helped, and make sure a person has read and understood every line and answers for it. Unreviewed AI output will not be merged.

## Conduct

See the [code of conduct](CODE_OF_CONDUCT.md). In short: be straightforward and kind, disagree about the work and not the person, and never invent a result.
