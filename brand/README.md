# The <!-- name -->Honest Weights<!-- /name --> brand, as built

The decision this follows is the project's brand decision of 7 December 2026. This file records how the pages carry it out, so that the next change keeps to it.

## The one idea

**The cluster and the outlier.** Honest machines land close together near zero. A lie lands far away, on its own. That picture is the mark, the front page's chart, the result a person gets, and the social card.

- Honest results are drawn in ink.
- The one that is off is drawn in vermilion.
- Vermilion is used for that and for nothing else: not for links, buttons, errors or decoration.

## The mark

Two ink dots close together and one vermilion dot set apart, with the name, "<!-- name -->Honest Weights<!-- /name -->", set plainly beside it in Hanken Grotesk. The name is decided in `brand/name.mjs` and written here by the build script. No box. Files: `brand/mark.svg`, `public/icon.svg` (which follows light and dark), `public/icon-180.png`.

## Type

| Role | Typeface | Where |
| --- | --- | --- |
| Headlines | Newsreader, weight 500 | `h1`, `h2`, and the large figure on a result |
| Text and interface | Hanken Grotesk | Everything else people read or press |
| Figures | Martian Mono at 87.5% width | Number cells in tables, the chart's axis, commands |

- Five sizes: 56, 26, 19, 17 and 14 pixels at desktop width. The mono sits at 13.
- Sentence case everywhere. No capitals with letter-spacing.
- Numbers inside a sentence are in the text face. The mono is for columns and axes.
- Tabular figures are switched on only on number cells.

How the font files were made is in `public/fonts/README.md`.

## Colour

| Token | Light | Dark | Used for |
| --- | --- | --- | --- |
| `--bg` | `#FBFBF9` | `#111113` | The page |
| `--text` | `#18181B` | `#EDEDEA` | Text, the filled button, honest dots |
| `--muted` | `#5D5D63` | `#A1A1A6` | Captions, table headings, secondary text |
| `--rule` | `#E4E3DF` | `#2A2A2E` | Hairlines between sections and rows |
| `--border` | `#8A8A90` | `#707077` | Edges of fields, tick boxes and the one panel |
| `--accent` | `#C2361B` | `#EC5C40` | The one that is off |

Contrast, by the WCAG formula:

| Pair | Light | Dark | Needs |
| --- | --- | --- | --- |
| Text on page | 17.1 | 16.1 | 4.5 |
| Muted text on page | 6.3 | 7.3 | 4.5 |
| Vermilion on page | 5.3 | 5.5 | 4.5 as text, 3 as a dot |
| Field and panel edges on page | 3.3 | 3.8 | 3 |
| Button label on the filled button | 17.1 | 16.1 | 4.5 |
| Hairline rules on page | 1.2 | 1.3 | none: they are not needed to find or use anything |

Light is the identity. Dark follows the system and uses the same tokens. There are no fills behind blocks in either.

## Layout

- Text runs in one column of 36em. Tables and the chart may be wider, up to 1080 pixels: give them the class `wide`.
- Sections are separated by a hairline and space.
- One bordered area per page at most, and only around what a person operates: the measuring panel, the lending controls, the job form. Class `panel`.
- One filled button per screen. Every other action is a text link, including buttons, which take the class `quiet`.
- The theme switch is in the footer.
- Motion happens once: a person's dot landing in the cluster. It is off when the system asks for reduced motion.

## Voice

- Short, plain sentences. Headlines say the finding in words; the figures sit under them with what they measure.
- A limit is stated once, where it matters, as a fact.
- Credits are recorded, received and spent, never earned. "Lend" belongs to the swarm, not to the record.
- Never: hype, urgency, apology, or any claim about size.

## Rules added from the written report

- **Every chart and table of the record carries one source line**: the test, the model, how many rows and how recent, the licence, a CSV and the method. `ledger-view.js` writes it.
- **One count per screen.** The front page leads with the count the chart shows. Any other count is explained once, in its table.
- **The unit is named where it first appears**: points of the model's own score, with a link to the method.
- **No full stops on headings.** The front page's headline is two sentences and keeps its own.
- **The spread is also drawn in text**: in the README, and in the command-line tool's output.
- **This is the last redesign before launch.** After it, change only what testing with real people shows is broken.

## What must not come back

Paper or manila fills, dotted leader lines, "N.B." and "§" markers, stamps and badges, a boxed wordmark, capitals with letter-spacing, hatching, a second accent colour, cards around every block, and the same caveat said several times.

## Where the name and the figures live

- **The name** is `--name` at the top of `public/style.css`, which every page reads. It is also written out in the README's title and in `brand/social-card.mjs`.
- **The figures** on the front page and the card come from `public/ledger.json`. `node scripts/build-ledger.mjs` writes them in, and a test fails if they are out of date.

## The measuring journey (final pass)

- **Plain words first.** A result opens with one sentence in the headline face ("Your machine agrees with the others." or "Your machine lands outside the honest cluster."). The figure and its definition come second, in the text face. The front page's chart caption is one plain sentence; the exact definition is the small line under it.
- **The wait shows the work.** The panel lists the six real steps in order and marks each as it starts and finishes: a filled dot when done, heavier type and a ring for the one under way, muted for the ones to come. Nothing is delayed or sped up, and there is no progress bar. The chart is already there, with a dashed ring that is not placed at any value until there is one.
- **The result is the same chart.** The machine's dot is an open ring among the filled dots of the same test, and the caption says how many there are. No rank and no percentile.
- **Dots** are 3.6 units on a line 640 units long, and the chart is drawn a second time 320 units long for phones, so a dot is about 7 to 8 px across on both. The short line at 3 is gone; the limit is said in words.
- **What the record covers** is written by `scripts/build-ledger.mjs` into the front page and the measuring page, from the ledger. The first accepted row of each kind that was asked for keeps a note.
- **Sharing** is three plain actions after a result: copy a link, copy as text, save a picture. The picture is drawn in the browser. A link pasted into a chat shows the site's one card, not that result: a picture per result would need a server.
