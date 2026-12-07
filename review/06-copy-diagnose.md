# Copy diagnosis (Website Copywriting & Positioning: copy-diagnose)

**Pages:** the front page (`public/index.html`) and the measure page (`public/measure.html`), as served at `http://localhost:8793/`. Text was read from the files and the rendered pages, so script-written text was included.
**Reader:** a developer or hardware hobbyist arriving from Hacker News, r/LocalLLaMA or r/homelab.
**The one action:** measure their own machine, then add a row and share the result.
**Fixed:** the headline, and the honesty rule (no invented numbers, urgency or social proof). No injected content found.

## The answer first

The positioning is clear and the wording is strong. What holds the page back is **message order**, plus one missing "why it matters" clause:

1. **The reason to care is four sections down.** The lede says *what* ("We measure the gap in public, so a computer that lies stands out") but not *why a computer would lie, or who needs to know*. The answer is in "How it's measured, and why": "The record is what lets strangers' computers check each other's AI work." A Hacker News reader who stops at the first screen has a neat chart and no stake.
   - Existing: "Run the same AI model on two computers and the numbers never quite match. We measure the gap in public, so a computer that lies stands out. Add yours from a browser tab."
   - Effect: the reader thinks "interesting" rather than "this matters".
   - Fix: bring the project's own sentence into the lede (it is already in the README's opening): "…so a computer that lies stands out. That is what lets strangers' computers check each other's AI work."
2. **The call to action arrives after three blocks of fine print.** Order: chart → caption → definition → source → status → button. The chart raises "where would mine land?", and the answer (the button) is ~280 px later, under the first screen on laptops and phones.
   - Fix: put the button right after the caption; the definition and source follow it.
3. **A shared result has no next step.** On `measure.html?r=…` the heading "A shared result" and the verdict appear four screens down, and the actions are hidden, so there is no call to action at all for the person the project most needs to convert.
   - Fix: show the shared result first, name the machine, and offer "Measure yours".
4. **One drifted claim.** "42 automated tests…" (the suite now runs 49). Remove the number rather than chase it.
5. **One inexact caption.** "Each dot is one computer's result", but one Mac appears twice (graphics chip and processor). Use "Each dot is one measurement."

## Layers

- **Positioning: clear.** Category (a public record, not a benchmark), difference ("not how fast, and not one machine against itself, but how far different machines' numbers sit from each other"), and route (a browser tab, no account to measure) are all stated. The one gap is the stake (finding 1).
- **Message order: the main problem** (findings 2 and 3). The measure page's order is right for its job. Costs before the button is a fixed decision that the evidence supports (honesty about cost lowers worry).
- **Wording: strong.** Short sentences, the reader as subject on the measure page ("See where your computer lands among the others"), concrete figures, no stock phrases. "Honest computers give almost the same scores" is specific and checkable.

## Notes on proof and urgency

- **Proof is real and identifiable:** each ledger row links to the GitHub Actions run that produced it, or says "the maintainer's machine". That is better proof than testimonials and needs no change.
- **Urgency: absent, which is right.** No suggestion to add any. The "Not on the record yet" list is a real, ledger-generated gap, and it does the motivating work honestly.

## Ranked fix summary
1. Shared-link landing: result first, named machine, "Measure yours".
2. Front page: move the action row up to directly under the caption.
3. Lede: add the stake in the project's own words.
4. Remove the drifted test count.
5. "Each dot is one measurement."
