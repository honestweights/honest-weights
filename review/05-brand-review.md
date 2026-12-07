# Brand review (Marketing plugin: brand-review)

**Content reviewed:** `public/index.html`, `public/measure.html` (with the strings in `measure.js` and `ledger-view.js`), `README.md`.
**Guidelines:** `/Users/paddy/moonshots/BRAND.md` (character, voice, word list, "additions from the written report"), the honesty rule, and OUTREACH.md's "Psychology at every step".

## Summary

- **Overall:** high alignment. The voice is the "careful scientist who explains plainly" the brand asks for. Every figure on the front page and in the README's record block is generated from the ledger, and limits are stated as facts.
- **Strengths:** headlines say the finding; the unit is named where it first appears; one count per screen; the cluster drawn in text in the README; no hype, no urgency, no invented social proof anywhere.
- **Most important improvements:** two hand-written figures have drifted from the truth (the front page's "42 automated tests"; the README's table of seven machines, which duplicates the generated record of ten); one remnant of the old name ("On loan to it right now"); two words from the rejected costume ("slip") and from the banned list ("earned").

## Detailed findings

| Issue | Location | Severity | Suggestion |
|---|---|---|---|
| A hand-written count that is now wrong: "42 automated tests, most of them of the checking". `node --test` runs 49. | `public/index.html` #tested, "Tested" list | **High**: honesty rule ("every figure from the ledger"); a reader who runs the tests sees a different number. | Drop the number: "Automated tests of the checking: cheats, colluding pairs, a lazy checker, a restart." |
| A hand-written results table in "How far honest machines differ" with 7 rows. The record has 10. It shows rounded figures ("40.4", "0") in a different format from the record, under different column names ("Worst honest token", "Wrote the same text"). | `README.md`, "Checking language-model output" | **High**: two versions of the record, one of which is out of date and will drift further with each accepted row. | Replace the table with a pointer to the generated record ("The record so far", the front page and `public/ledger.json`). Keep the sentence on why text is never compared. |
| "On loan to it right now: N computers." | `public/index.html` inline script (swarm-here) | **Medium**: "On Loan" was the rejected name, dropped for its collisions. "Lend" is the swarm's verb. | "Lent to it right now: N computers." |
| "Either way you get a slip with your result." | `README.md`, "Measure your machine" | **Medium**: "slip" belongs to the rejected lending-desk costume. | "Either way you see your result straight away." |
| "earned and purchased credits" | `README.md`, "What has been tested" | **Medium**: word list: credits are "recorded, received and spent, never earned". | "received and purchased credits" |
| "Your graphics card works hard while it runs" | `public/index.html`, "What it costs you" | **Low**: the measure page runs on the processor too, and Apple silicon has no card. Inconsistent with the measure page's "this computer working at full effort". | "This computer works at full effort for a short while, so expect the fans." |
| "Each dot is one computer's result." Two of the dots are one Mac measured two ways (graphics chip and processor), and the table says "A machine measured two ways counts twice". | `public/index.html` figcaption | **Low**: exactness. The README already says "Each `o` is one honest measurement". | "Each dot is one measurement." The rest of the caption is unchanged. |
| "Early days" status: it is said once on the front page as a fact, and the README's opening says "Early days: no NVIDIA or AMD card has been measured yet". | both | ✅ Compliant: one line each, not repeated in several styles. | — |
| Headings without full stops | all pages | ✅ | — |
| Vermilion used only for "the one that's off" | CSS: `.off`, `.verdict.off`, `.tag.banned`/`.outside` | ✅ | — |

## Revised sections (top issues)

**1. Front page, "Tested"**
- Before: "42 automated tests, most of them of the checking: cheats, colluding pairs, a lazy checker, a restart."
- After: "Automated tests of the checking: cheats, colluding pairs, a lazy checker, a restart."

**2. README, "How far honest machines differ"**
- Before: a 7-row hand-written table, then "The last column is why text is never compared: honest machines word about a third of the answers differently."
- After: "Every measurement is in the record: drawn under "The record so far" above, as a table on the front page, and as data in `public/ledger.json` and each test's CSV. All of it is generated from `results/`. Honest machines wrote about a third of the answers word for word differently, which is why text is never compared."

**3. Front page, swarm line**
- Before: `On loan to it right now: 3 computers.`
- After: `Lent to it right now: 3 computers.`

## Legal and compliance flags

- **Unsubstantiated claims:** none found. There are no superlatives. The comparison with webgpu-bench and LocalScore is factual and fair. It says what each does, in their own terms, and how this differs.
- **Testimonials:** none. Correct.
- **Disclaimers:** the electricity figure is labelled "a rough guide from published power figures, not a measurement of your machine", and the time "a guess from one machine, not a promise". Good.
- **Licence:** the AGPL is stated in the footer, the source lines and the README. The README's "Versions published before 7 December 2026 were released under the MIT licence" is a legal statement for the owner to confirm. It's flagged, not changed.
- **AI disclosure:** "Built by one person, with heavy help from Claude, an AI model." appears on the site and in the README. This matches the community rules in OUTREACH.md.

## After review
Applied in this branch: the high and medium items, and the two low ones (see `PLAN.md`).
