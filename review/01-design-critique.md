# Design critique (Design plugin: design-critique)

Run 7 Dec 2026 on branch `review/skills` at `99f122d`, served by `node coordinator.mjs --port 8793 --no-save`.
Looked at: every page in light and dark, at 1280 × 860 and 375 × 812 (full-page shots in `screenshots/before/`, first-screen shots with `-fold`), plus the measure page's preview states (`?preview=done`, `outside`, `measuring`) and a shared result link (`?r=…`). Context: the launch product of a one-person open-source project, final polish before a five-second test with strangers. The visitor arrives from Hacker News, r/LocalLLaMA or r/homelab, often on a phone.

## Overall impression

The front page passes the two-second test: the headline says the finding, and the chart (a tight ink cluster at 0, one vermilion dot at 40) proves it at a glance. It is calm and exact and looks like a record, not a product page. The biggest opportunity is the moment after that, where the visitor wonders "where would my machine land?". The answer to that is the measure button, and it sits under about 280 px of fine print, so it is below the first screen on most laptops and on every phone. The second is the shared-result link: whoever opens it lands on a page that does not show the result they were sent.

## Usability

| Finding | Severity | Recommendation |
|---|---|---|
| A shared result link (`measure.html?r=…`) opens at the top of "Measure this machine". The shared result is rendered 3,336 px down (measured in the built-in browser at 556 px wide), after the costs, the panel and the steps. The person who was sent the link has to scroll four screens to find what they were sent, and the shared view then offers no next step, because `#result-actions` is hidden for shared results. | 🔴 Critical | When the page is opened from a shared link, show the shared result first: scroll it into view and focus its heading, then offer one ink button, "Measure yours", that goes to the panel. |
| Front page: the primary button "Measure this machine" sits at about y = 830 px on a 1280 × 860 window. That is below the first screen on a 1280 × 720 or 1366 × 768 laptop, and about 2.5 screens down on a 375 px phone (`front-*-fold.png`). Between the chart and the button come the definition paragraph, the source line and the status line. | 🟡 Moderate | Put the action row directly after the chart's plain caption, with the definition and source line straight after it. The chart still answers the headline, and the next step follows the question the chart raises. |
| Shared result verdict reads "This machine agrees with the others." although the link carries the machine's name ("Apple M4"). | 🟢 Minor | Name it: "Apple M4 agrees with the others." |
| After a run finishes, the page scrolls to the result, but keyboard focus stays on the Start button, which is now a quiet link. | 🟢 Minor | Move focus to the result heading (`tabindex="-1"`). |
| The Start button is disabled until the consent box is ticked, and the panel does not say why. | 🟢 Minor | Accept: the box is directly above, and "no pre-ticked boxes" is a fixed decision. Leave it. |

## Visual hierarchy

- **What draws the eye first:** the Newsreader headline, then the vermilion dot. Correct: the finding, then the proof.
- **Reading flow:** headline → lede → chart → plain caption → *small grey definition → small grey source → status line* → button. The three small blocks interrupt the run from "the chart raises a question" to "here is how to answer it".
- **Emphasis:** right on the result screen (the verdict in display type is the peak) and right on the measure page (costs before the button). On the front page the ink button is the second-heaviest element, but it arrives late.

## Consistency

| Element | Issue | Recommendation |
|---|---|---|
| Skip link | `404.html` gives `<main>` `tabindex="-1"` and focuses it on click; the other pages don't. Chrome moves the sequential-focus start anyway, so this is harmless today. | Leave it. Note only. |
| Front page "What it costs you" | It says "Your graphics card works hard", but the browser test can run on the processor, and on Apple silicon there is no card. The measure page says "this computer working at full effort". | Use the measure page's wording. |
| Number words | The status line says "ten results"; the tables say "10 measurements". This is deliberate (words in sentences, figures in tables). | Keep. |
| Dark theme | It holds on every page: all tokens are swapped, the vermilion is lightened, and no paper tones remain. | — |

## Accessibility (headline; full audit in `02-accessibility-review.md`)

- **Colour contrast:** every text token passes AA in both themes (text 17.1 and 16.1, muted 6.3 and 7.3, vermilion 5.3 and 5.5).
- **Touch targets:** nav links, buttons and quiet buttons are 44 px or taller. Inline links in sentences are exempt.
- **Readability:** body text is 17 px with 1.55 leading, and text runs about 36em wide.

## What works well

- The chart is the brand, and it is real data. The open ring among filled dots reads instantly on the result (checked at 2×: `scratchpad ring.png`).
- One motion only: the ring lands, and it is turned off under reduced motion.
- The costs come before the button, and the "What this page records" section is unusually honest for a page of this kind.
- Phone layout: no sideways scroll on any page at 375 px (checked with `scrollWidth` on all 40 shots). Ledger rows turn into label and value pairs.

## Priority recommendations

1. **Fix the shared-link landing.** It is the one step where the project depends on a stranger's click, and right now that click lands on the wrong part of the page.
2. **Bring the front-page button into the first screen**, by moving the action row up to the caption.
3. **Name the machine in a shared verdict, and move focus to the result**, so the peak moment is announced and can be found.
