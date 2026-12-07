# Frontend design review (frontend-design skill)

The skill is written for building. Used here as a review against its principles, with the brand fixed by BRAND.md. Where the skill's "AI-default" list collides with a fixed brand choice, the brand wins, and the collision is recorded for the main session rather than changed.

## Subject, audience, job (as the skill asks)
- **Subject:** a public measurement record, closer to a lab notebook or a standards body than to a startup.
- **Audience:** developers and hardware hobbyists from Hacker News, r/LocalLLaMA, r/homelab and Level1Techs. They are sceptical, allergic to hype, and many arrive on phones.
- **Primary job:** show the finding in five seconds, then turn "where would my machine land?" into a run.

## Against the skill's principles

| Principle | What the site does | Verdict |
|---|---|---|
| Open with the most characteristic thing in the subject's world | The hero is the real chart from `ledger.json`: the cluster and the outlier. | ✅ This is the one memorable element, and it is the data. |
| Typography carries the personality; two families, clearly distinct | Newsreader for headlines, Hanken Grotesk for text, Martian Mono only for figures. Five sizes. | ✅ Three families, but the third is strictly for numbers. Fine. |
| No single accented word in a headline; no all-caps labels; no needless eyebrows | None. Headings are sentence case without full stops. | ✅ |
| Structure encodes information (numbering only for sequences) | The numbered list is used only for the four-step method and the command-line steps, which are real sequences. The measuring steps are a real ordered list. | ✅ |
| One orchestrated motion | Only the ring landing (500 ms), turned off under `prefers-reduced-motion`. | ✅ |
| Line length under 80 characters | Text column 36em ≈ 70–75 characters at 17 px. | ✅ |
| Quality floor: responsive, focus visible, reduced motion, accessible | No overflow at 320 px, 2 px focus ring, motion off when asked, AA contrast. | ✅ |
| Spend boldness in one place; remove one accessory | The bold thing is the chart. Candidates to remove: the second "How it's measured" link right under the definition's own "How it's measured." link. | ⚠️ Small. It goes away when the action row moves up. |
| Write from the user's view; failures give direction | Yes. See `03-ux-copy.md`. | ✅ |

## The skill's list of "AI-generated defaults", checked

| Default trait | Present? | Decision |
|---|---|---|
| 2. Near-black background with a single vermilion accent | Yes, in **dark** mode (`#111113` + `#EC5C40`). | **Brand-fixed**, not changed. Mitigated because light is the identity and dark only follows the system. Recorded for the main session. |
| 3. Broadsheet hairline rules | Yes: sections are split by hairlines and space. | **Brand-fixed** ("Separate sections with hairline rules and space, not boxes"). The radius is not zero everywhere (6 px buttons, 8 px panel), and there are no newspaper columns. Keep. |
| 5. Meta strings joined with middle dots ("A · B · C") | Yes: "CSV · Method" in the source lines, "With the native app · Qwen3 4B, 4-bit" in the table headings, "processor, Linux · one of GitHub's own machines". | Minor. The source line is brand-specified, and the dot separates two links. Not acting. Recorded. |
| 5. A monospace face for small data labels | Yes: the axis labels and table figures are in Martian Mono. | **Brand-fixed** ("Figures: Martian Mono … the chart's axis"). Here mono is a choice for figures only, never labels, so it reads as data, not chrome. Keep. |
| 5. A "→" appended to links | No. | ✅ |
| 4. SaaS card kit | No: one bordered panel per page, no shadows, no gradients. | ✅ |
| 1. Cream background and terracotta | No: the background is near-white `#FBFBF9`, not cream. The accent is vermilion `#C2361B`, which is redder and darker than the `#D97757` tell. | ✅ |

## Layout notes
- The front page's first screen (1280 × 860) holds the headline, lede, chart and caption, then three small grey blocks. The CTA lands at the fold. On a 375 px phone the first screen is header, headline, lede and chart, and the CTA is about 2.5 screens down. This is the one layout change worth making (see `01-design-critique.md`).
- Phone header: the mark on one row, the four nav links on a second. That's acceptable. A single row would need smaller type or a menu, and either is worse.
- The chart's dots are 3.6 units on a 640-wide drawing, swapped to a 320-wide drawing at ≤ 520 px. That's a deliberate, good decision (dots stay about 8 px on a phone).

## Verdict
The site already follows the skill's core advice: one bold idea (the chart), quiet everywhere else, and copy that does one job per element. The skill's generic tells that remain are brand decisions and are recorded, not changed. The skill would change only the order of the front page's first screen.
