# Accessibility audit (Design plugin: accessibility-review, plus an Axe scan)

**Standard:** WCAG 2.1 AA (the Axe scan also ran the 2.2 AA and best-practice rules) | **Date:** 7 Dec 2026 | **Commit:** `99f122d`

## About the Axe scan

The Axe Accessibility plugin's MCP server **failed to connect in this session** ("Connection closed"), so its `analyze`/`igt` tools were unavailable. To keep the audit a real scan, I ran the same engine directly: **axe-core 4.10.2** injected into Chromium (Playwright 1.49) on every page, in light and dark, at 1280 × 860 and 375 × 812, with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and `best-practice`. Then a scripted keyboard walk: Tab through each page, recording every stop, whether it is visible, whether it has a focus outline, and its size. Raw output: `axe-before.json` (every node) and `axe-before-summary.txt`. The script is `axe.mjs`, kept in the session scratchpad.

`source.html` is a `<meta refresh>` to GitHub, so its results are GitHub's own page and are excluded below.

## Summary

**Issues found:** 4 | **Critical:** 0 | **Major:** 0 | **Minor:** 4

Axe found **0 violations** on all nine pages and states the project owns (front, measure, measure result, measure outside, measure measuring, lending, job, board, 404), in both themes and at both widths. It left 4 items "needing review", and all of them are false positives (see the table below). The keyboard walk found no traps and no hidden focus stops, and every stop has a visible 2 px outline. Reflow at 320 px wide (WCAG 1.4.10): no sideways scroll on any page (checked with `scrollWidth` = 320).

## Findings

#### Perceivable
| # | Issue | WCAG Criterion | Severity | Recommendation |
|---|-------|---------------|----------|----------------|
| 1 | The chart's baseline (`.chart .line`, `--rule`) is 1.24:1 in light and 1.32:1 in dark. | 1.4.11 Non-text contrast | 🟢 Minor, and not a failure | The line is decorative. The dots carry the meaning: ink is 17:1, vermilion 5.3:1, and the ring's stroke is ink. The figures are also in the text. No change. |

#### Operable
| # | Issue | WCAG Criterion | Severity | Recommendation |
|---|-------|---------------|----------|----------------|
| 2 | When a run finishes, the page scrolls to `#result`, but focus stays on `#start`. A screen-reader user hears "Finished. Your result is below." from the live region and then has to find it. A shared link (`?r=`) neither scrolls nor focuses at all. | 2.4.3 Focus order (advisory) | 🟢 Minor | Give `#result-heading` `tabindex="-1"` and focus it after a run, and when the page is opened from a shared link. |
| 3 | Inline links in source lines ("CSV", "Method") are 27 × 18 px. | 2.5.8 Target size (2.2) | 🟢 Minor, exempt | Exempt as inline links in a sentence. Axe agrees (no `target-size` finding). No change. |

#### Understandable
| # | Issue | WCAG Criterion | Severity | Recommendation |
|---|-------|---------------|----------|----------------|
| 4 | The Start button is disabled until the consent box is ticked, and nothing says why. | 3.3.2 Labels or instructions | 🟢 Minor | The box sits directly above with a full sentence, and the disabled state is announced. The fixed decision "no pre-ticked boxes" keeps the box. No change. |

#### Robust
No issues. Landmarks: `header`, `nav[aria-label=Main]`, `main` and `footer` on every page. The ledger tables keep explicit `role="table/row/cell"`, so their meaning survives the `display:block` phone layout. The measure panel's status line is `aria-live="polite"` and is only written when it changes.

### Axe "needs review" items (all checked by hand)
| Rule | Where | Verdict |
|---|---|---|
| `color-contrast` | `measure.html` `li > pre > code` at 375 px; board table headers at 375 px; job page `#texts` | False positive: the element sits in a horizontally scrolled box, so Axe cannot see its background. The colours are the ordinary text tokens on `--bg`. |
| `th-has-data-cells` | Board and job tables | False positive: the tables are empty because no swarm work has run on this coordinator. They fill from `/api/state`. |

## Colour contrast check
| Element | Foreground | Background | Ratio | Required | Pass? |
|---|---|---|---|---|---|
| Body text, light | #18181B | #FBFBF9 | 17.10:1 | 4.5:1 | ✅ |
| Muted text, light | #5D5D63 | #FBFBF9 | 6.31:1 | 4.5:1 | ✅ |
| Vermilion (verdict "outside", tags), light | #C2361B | #FBFBF9 | 5.28:1 | 4.5:1 | ✅ |
| Input and checkbox border, light | #8A8A90 | #FBFBF9 | 3.31:1 | 3:1 | ✅ |
| Body text, dark | #EDEDEA | #111113 | 16.08:1 | 4.5:1 | ✅ |
| Muted text, dark | #A1A1A6 | #111113 | 7.33:1 | 4.5:1 | ✅ |
| Vermilion, dark | #EC5C40 | #111113 | 5.54:1 | 4.5:1 | ✅ |
| Input and checkbox border, dark | #707077 | #111113 | 3.84:1 | 3:1 | ✅ |
| Chart baseline (decorative) | #E4E3DF / #2A2A2E | bg | 1.24 / 1.32 | n/a | n/a |

## Keyboard navigation (from `axe-before.json` → `keyboard`)
| Page | Stops | Notes |
|---|---|---|
| Front | 38 | Skip link → mark → 4 nav links → chart links → **"Measure this machine" is stop 10** → each ledger table is a focusable scroll region (`tabindex=0`, labelled) → footer → theme button. Every stop has an outline. |
| Measure (ready) | 16 | The disabled Start and Stop are skipped, as expected. Ticking consent with Space enables Start. Code blocks are focusable for horizontal scrolling. |
| Measure (result) | 22 | "Add it to the record" → Copy a link → Copy as text → Save a picture, in reading order. |
| Measure (measuring) | 14 | Stop is reachable. |
| Lending, job, board, 404 | 18 / 23 / – / – | Sub-navigation reachable. `details > summary` is 44 px. |

Enter or Space work on every button (native elements). There are no custom widgets, so Escape and arrow keys are not applicable.

## Screen reader (reasoned from the DOM; no real screen reader was run)
| Element | Announced as | Issue |
|---|---|---|
| The mark | "Honest Weights front page, link". The name comes from CSS `content: var(--name)` plus a hidden " front page". | CSS-generated text is in the accessible name in Chrome, Safari and Firefox. It's fragile only in very old assistive technology. Note only. |
| Front chart | "image, Each dot is one computer's result…" | Good. The figures are in the following paragraph. |
| Measuring steps | A list with `aria-current="step"` on the step under way | Good. |

## Priority fixes
1. **Move focus to the result heading after a run, and on a shared link.** This helps screen-reader and keyboard users reach the peak moment. It's shared with design finding 1.
2. Nothing else needs fixing. Not tested: VoiceOver and NVDA by hand, Safari and Firefox, Windows High Contrast.
