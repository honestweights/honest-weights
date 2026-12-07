# UX copy review (Design plugin: ux-copy)

**Context:** the measuring flow (`public/measure.html`, plus the strings in `public/measure.js` and `public/ledger-view.js`) and the front page's calls to action. The person is curious, a bit wary of a 182 MB download and of being tracked, and wants to see where their machine lands. Tone is set by BRAND.md: a careful scientist who explains plainly, never sells, no apology, no hype.

Overall: the flow's copy is already unusually good. Buttons start with verbs and name their outcome. The confirmation lines echo the action ("Copy a link" → "Link copied."). Errors say what happened, that nothing was sent, and what to do next. The gaps are at the two places where the copy points the reader to their next step.

## Recommended copy

**Shared result, next step (new):** primary button **"Measure yours"**, after the shared result.
**Shared result, verdict:** "**Apple M4** agrees with the others." (the link's own label), not "This machine agrees with the others."
**Front page "What it costs you", electricity:** "Electricity. This computer works at full effort for a short while, so expect the fans." (now: "Your graphics card works hard while it runs, so expect the fans.")
**Front page, swarm line:** "Lent to it right now: 3 computers." (now: "On loan to it right now: …". "On Loan" was the old name, dropped because it collided with other projects; "lend" is the swarm's verb in BRAND.md.)

## Element-by-element

| Element | Current copy | Verdict |
|---|---|---|
| Front CTA | Measure this machine | ✅ A verb, specific, and the same words as the measure page's H1. |
| Front secondary | How it's measured | ✅ But it repeats the link in the definition just above it. Fine once the action row moves up (design finding 2). |
| Start button | Start measuring / Finish your run / Measure again | ✅ Each says what happens. |
| Consent | I have read what this costs. Download the model and use this computer until it finishes or I stop it. | ✅ States what will happen, not "I agree". Keep. |
| Disabled Start | (no hint) | Accept. The box is directly above. |
| Ready status | Not started. | ✅ Plain. |
| While working | Real steps: "Downloading the model: 63 of 182 MB", "Scoring summary 3 of 8" | ✅ Sets expectations with real progress. |
| Stopped | Stopped. The run was discarded and nothing was sent. | ✅ What happened, and what it means for privacy. |
| Failed | "{engine's reason}. Nothing was sent. You can try again, or use the command line below." | ✅ What, plus how to fix. |
| Unsupported | This cannot run here. … Nothing is wrong with your computer. Reload the page to try again, or use the command line below. | ✅ Blame-free, with a way forward. |
| Phone note | This looks like a phone or tablet. It may run out of memory before it finishes. Nothing is harmed if it does. | ✅ Honest. A phone is on the "not on the record yet" list, so it is good that the note doesn't discourage trying. |
| Verdict (run) | Your machine agrees with the others. / Your machine lands outside the honest cluster. | ✅ The finding before any number. |
| Verdict (shared) | This machine agrees with the others. | ⚠️ The link carries the machine's name. Use it. |
| Outside limits | That is a finding, not a fault, and exactly what the record needs. | ✅ Turns a "fail" into a contribution. |
| Send | Add it to the record | ✅ Matches the record's vocabulary. |
| Share | Copy a link / Copy as text / Save a picture | ✅ Each confirmation names what was copied and that nothing was uploaded. |
| Shared view, next step | (none: the actions are hidden) | ❌ A dead end at the moment the visitor is most curious. Add "Measure yours". |
| Ask | Know someone with an NVIDIA graphics card? Send them this page. | ✅ A specific, real gap, generated from the ledger. |
| Accepted | Your result is in the record now. Thank you, Ada. | ✅ |

## Alternatives for the shared-view CTA

| Option | Copy | Tone | Best for |
|---|---|---|---|
| A | Measure yours | Plain, the same verb as the site | **Recommended.** Matches "Measure yours." under the coverage panel and the H1. |
| B | Where does yours land? | A question | Already the last line of "Copy as text". Better kept as the sentence above the button than as the button itself. |
| C | Measure this machine | Exact echo of the H1 | Reads oddly right under someone else's machine. |

## Rationale

The person who opens a shared link didn't come for the tool; they came because a friend's machine "agrees with the others". The copy has to show that first, then give one verb that turns curiosity into a run. Every other screen already does this.

## Localization notes

The site is English-only. Number words ("ten results") come from `inWords()`, which a translation would replace. Avoid idioms ("spin up") in strings that might be translated.
