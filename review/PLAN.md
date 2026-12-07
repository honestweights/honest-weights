# Review plan: what will change, why, and what it touches

Branch `review/skills`, cut from `design/lending-desk` at `99f122d` (49 tests pass).
Pipeline: **use the skills → research each change and what it affects → execute.**
Mid-review, the owner added: *"ensure the project is entirely engineered for virality, everything down from copywriting to the outreach/launch."* So virality is the main lens. The honesty rule and the other fixed decisions still hold (see "For the main session" for the levers that would need them changed).

## The skills' raw output

| File | Skill |
|---|---|
| `01-design-critique.md` | Design plugin: design-critique |
| `02-accessibility-review.md`, `axe-before.json`, `axe-before-summary.txt` | Design plugin: accessibility-review, plus an Axe scan (axe-core 4.10.2 in Chromium, every page × light/dark × 1280/375, plus a keyboard walk). **The Axe plugin's MCP server failed to connect this session**, so the same engine was run directly. |
| `03-ux-copy.md` | Design plugin: ux-copy |
| `04-frontend-design.md` | frontend-design |
| `05-brand-review.md` | Marketing plugin: brand-review |
| `06-copy-diagnose.md` | Website Copywriting & Positioning: copy-diagnose (front and measure pages) |
| `virality-research.md` | Research for the owner's virality request: comparable tools, link previews, README conversion, launch posts |
| `screenshots/before/` | Every page, light and dark, 1280 and 375 (full page), plus `-fold` first screens |

Headline result: **Axe found 0 violations** on every page the project owns. The keyboard walk found no traps and a visible focus ring on every stop. No sideways scroll at 320 or 375 px. The work is about **conversion and sharing**, not repair.

---

## Changes I will make

Each item lists the evidence, the exact change, what it affects, and any conflict with a fixed decision.

Shared notes on what changes can touch:
- `scripts/build-ledger.mjs` rewrites only the regions between `<!-- ledger:… -->` comments and the elements with generated ids (`cap-count`, `cap-honest`, `cap-swapped`, `status-count`, `status-missing`, `chart-source`, `coverage`, `record-tables`) in `public/index.html` and `public/measure.html`, plus `brand/social-card.svg`, the CSVs and the README's `ledger:record` block. The staleness test compares each file with `applyToPage(file)`. **None of the changes below edits inside a generated region**, and moving a generated region keeps its comments and ids, so the staleness test keeps passing without a rebuild. A rebuild is run anyway as a check after each commit.
- `public/style.css` is shared by every page (front, measure, lending, job, board, 404, source). New rules are scoped to new class names, so other pages cannot change.
- The name test fails if "Honest Weights" is spelled out in `public/`, `brand/`, `scripts/` or the issue templates outside `<!-- name -->` comments. Meta tags cannot hold comments, so **no new tag spells the name**.
- The host test fails if a page mentions an `https://` host that the measuring page does not account for.

### 1. A shared result link lands on the result, names the machine, and offers "Measure yours"
- **Evidence:** design-critique (🔴 Critical), ux-copy (❌ dead end), copy-diagnose (fix 3), accessibility (focus). In the built-in browser, `measure.html?r=…` opens at the H1, and `#result` is 3,336 px down (`getBoundingClientRect().top`). `#result-actions` is hidden for shared results, so there is no next step. The verdict reads "This machine agrees…" although the link carries the name. Virality research: the click on a shared result is the only step that depends on a stranger. What the recipient sees first decides whether the loop continues.
- **Change:**
  - `measure.js`: on a shared link, scroll `#result` into view and focus `#result-heading`. The verdict uses the link's label ("Apple M4 agrees with the others.").
  - `measure.html`: a new `<div class="actions" id="result-yours" hidden>` inside `#result`, holding one ink button, "Measure yours", that goes to `#main` (the top of the page). That way the costs are still read before the Start button.
  - After a finished run, focus also moves to `#result-heading` (`tabindex="-1"`).
- **Affects:** `public/measure.html`, `public/measure.js`. No generated region. The previews (`?preview=done|outside`) take the same path as a run, and stay labelled "A design preview". Reduced motion: `scrollIntoView` keeps the default jump, with no smooth scrolling. Phone and dark: no new styles. Tests: none pin these strings. The host test is unaffected.
- **Conflicts:** none. It keeps "one primary button per screen", because a shared view hides the send and share actions, so "Measure yours" is the only ink button. It keeps "costs before the button", because "Measure yours" leads to the top of the page, not past the costs.

### 2. The front page's button moves up to sit straight under the chart's caption
- **Evidence:** design-critique (🟡), frontend-design, copy-diagnose (fix 2). In `screenshots/before/front-desktop-light-fold.png` the button is at about y = 830 of 860: below the first screen on 1280 × 720 and 1366 × 768 laptops. In `front-phone-*-fold.png` it is about 2.5 screens down. Between the chart and the button sit the definition, the source line and the status line. OUTREACH.md "Land": the chart leaves one question, "where would my machine land?", and the next step should answer it.
- **Change:** in `public/index.html`, close `<figure>` after `<figcaption>`. Then comes the action row with the one ink button "Measure this machine". The secondary "How it's measured" link is dropped, because the definition just below links to the method and so does the source line. Then a `<div class="chart-notes">` holds the definition paragraph and `#chart-source` unchanged, then the "Early days" status line. `style.css` gets `.chart-notes` with the spacing `.chart p` had.
- **Affects:** `public/index.html` (the `ledger:chart-source` region and its ids are moved, not edited; the staleness test still applies), `public/style.css` (one new class; no other page uses it). The SVGs keep `aria-labelledby="chart-caption"`. Phone: the button should land inside the first 812 px screen (to verify). Dark: no colour change. Reduced motion: n/a.
- **Conflicts:** BRAND.md says "every chart and table carries one line saying where it came from" and "name the unit where it first appears". Both lines stay directly under the chart, now under the button. The plain caption is still the first thing under the dots. I judge this compatible; the main session can reverse it by moving one `<div>`.

### 3. Link previews: Open Graph and Twitter card tags on the front and measure pages
- **Evidence:** virality research (link-preview mechanics). `grep og: public/*.html` finds nothing. When the site's address is pasted into Reddit, X, Bluesky, Mastodon, Discord, Slack or LinkedIn, it shows a bare link with no picture. The social card already exists (`brand/social-card.png`, 1280 × 640) and is only used as the README image. Hacker News shows no previews, so this matters for every other place.
- **Change:** in the `<head>` of `index.html` and `measure.html`: `og:type`, `og:title`, `og:description`, `og:image` (absolute), `og:image:width`/`height` (1280/640), `og:image:alt`, `twitter:card=summary_large_image`. The image is `https://raw.githubusercontent.com/honestweights/honest-weights/main/brand/social-card.png`: the repository the site already links everywhere. It doesn't depend on where or whether the site is hosted, so no URL is guessed, and there's no second copy of the PNG to keep in sync. The titles are the headline (front) and "Where does your computer land?" (measure). No tag spells the name (the card itself shows it). The alt text has no figures, so it can't go stale.
- **Affects:** the two HTML heads. **The host test**: `raw.githubusercontent.com` is not in its list, so I add it there, with a comment that only link-preview robots fetch it and the page never contacts it. The "What this page contacts" list stays true, because a browser does not load `og:image`. Name test: no name. No generated region.
- **Conflicts:** none with the honesty rule (the card is the generated record). **For the main session:** the image URL points at `main`, so previews show the right card only once this work is merged to `main`. GitHub's own repository social preview has to be uploaded by hand (Settings → Social preview).

### 4. The front page lede says why the gap matters, in the project's own words
- **Evidence:** copy-diagnose (fix 1): the stake ("what lets strangers' computers check each other's AI work") is four sections down, in "How it's measured, and why". The README's opening already says it.
- **Change:** "Run the same AI model on two computers and the numbers never quite match. We measure the gap in public, so a computer that lies stands out. **That is what lets strangers' computers check each other's AI work.** Add yours from a browser tab."
- **Affects:** `public/index.html` only. Not the headline (fixed), not the meta description.
- **Conflicts:** none. The headline is unchanged, and the sentence already appears on the site.

### 5. Hand-written figures that have drifted, or will
- **Evidence:** brand-review (High). The front page says "42 automated tests"; `node --test` runs 49. The README's "How far honest machines differ" table has 7 rows; the record has 10, in different column names and rounding. The README image's alt text says "ten honest measurements … between 0 and 2 … at about 40", which will go stale with the next accepted row. The honesty rule: every figure comes from the ledger.
- **Change:** front page: "Automated tests of the checking: cheats, colluding pairs, a lazy checker, a restart." README: replace the table with a pointer to the generated record, keeping the sentence on why text is never compared. README image alt: describe the picture without figures.
- **Affects:** `public/index.html`, `README.md`, outside the generated regions. The README's `ledger:record` block and name comments are untouched; the staleness and name tests apply.
- **Conflicts:** none.

### 6. Old-name and costume words, and one inexact caption
- **Evidence:** brand-review (Medium/Low), ux-copy.
- **Change:**
  - `index.html` inline script: "On loan to it right now" → "Lent to it right now".
  - README: "you get a slip with your result" → "you see your result straight away"; "earned and purchased credits" → "received and purchased credits".
  - Front page costs: "Your graphics card works hard while it runs" → "This computer works at full effort for a short while".
  - Front caption: "Each dot is one computer's result." → "Each dot is one measurement."
- **Affects:** `public/index.html`, `README.md`. The caption is outside the generated region. The swarm line shows only when a coordinator serves the page.
- **Conflicts:** none. All of these move toward BRAND.md's word list.

### 7. A "Share…" button that opens the phone's own share sheet, where the browser has one
- **Evidence:** virality research, ranked change 8. Wordle's text spread where pictures couldn't, and most clicks from Reddit and chat apps happen on phones. Today a phone user has to copy, switch apps and paste. `navigator.share` hands the text and link to whichever app the person picks, in one tap, and only when they press it.
- **Change:** in `measure.html`, a quiet button "Share…" (`#result-share`, `hidden`) after "Save a picture". `measure.js` shows it only if `navigator.share` exists, and on press shares `{ text: shareText(…), url: linkFor(…) }`. The link opens the result itself, which now lands properly (change 1). Cancelling the sheet is silent. A failure says "Could not open this device's share menu."
- **Affects:** `public/measure.html`, `public/measure.js`. It is hidden on desktop Chrome and Firefox (no `navigator.share`), so the desktop layout is unchanged. Not shown for shared or preview results, because `#result-actions` is hidden for shared ones and previews use the same buttons. Tests: there is a test that copied text has no rank or percentile; the shared text is the same `shareText()`, so it is still covered.
- **Conflicts:** none. Nothing is shared without a press. No counter, no reward, and no pre-filled post to a named network (the OS sheet leaves the choice to the person).

---

## Virality: what the research says, and where each lever lands

The owner asked for the project to be engineered for virality, from the copy to the launch. `virality-research.md` (sources by URL) sharpens what OUTREACH.md already found. Spread comes mostly from one large broadcast. On Hacker News the title does all the work (finding-led titles got 283 to 495 points; bare tool names got 1 to 60). Comparable tools spread through **permanent result addresses and pictures** (Speedtest, Geekbench), **a plain text grid** (Wordle) and **press pick-up of a finding** (HIBP, EFF). They don't spread through share prompts.

| Ranked lever (research §"ten highest-leverage") | Where it lands |
|---|---|
| 1. Preview tags on the pages, pointing at the existing card | **This branch, change 3.** Rendering the card's PNG in CI is for the main session (it needs a browser in CI). |
| 2. A live "Measure your machine" link in the README's first screen, the About website, and the GitHub social preview | **Main session / owner.** The site isn't public yet, so there's no address to link. The README line is ready: "**[Measure your machine in a browser tab](<site>/measure.html)**: 182 MB, under a minute, nothing sent without a click." (figures as on the measure page). |
| 3. A launch write-up titled with the finding, hosted on the site with its own card | **Owner** (posts must be in the owner's words). |
| 4. A static page and card for each accepted row (`/r/<id>/`) | **Main session**: build-ledger plus a picture renderer; 1–2 days. Until then a pasted `?r=` link shows the site card, and change 1 makes the click land on the result. |
| 5. A page and card for each missing chip maker ("No AMD card on the record yet") | **Main session**: new generated pages. |
| 6. Stay present ~8 hours after posting; have the "what about my card?" reply ready | **Owner** (launch plan). |
| 7. Named, permanent "first on the record" credit and a warm, named first reply | Already built (`firstOf`, the thank-you). The merge-comment wording is **owner**. |
| 8. Share text that pastes cleanly, and the phone's share sheet | **This branch, change 7.** The text grid's proportional-font alignment is for the main session (see below). |
| 9. A citable page per chip | **Main session.** |
| 10. An optional contributor badge | **Main session**: it conflicts with BRAND.md's "no badges" as written. |

---

(Virality items for the README and launch, beyond the table above, are in "For the main session".)

---

## Findings I will not act on, and why

| Finding | Skill | Why not |
|---|---|---|
| Near-black dark theme with one vermilion accent reads as an "AI default" | frontend-design | Brand-fixed. Light is the identity. Recorded for the main session. |
| Hairline rules between sections; Martian Mono for the axis and figures | frontend-design | Brand-fixed. |
| Middle dots in "CSV · Method" and the table headings | frontend-design | Minor. The source line's form is brand-specified, and the dot separates two links. |
| Start button disabled until the consent box is ticked, with no hint | ux-copy, accessibility | "No pre-ticked boxes" is fixed, and the box is directly above the button with a full sentence. |
| Chart baseline at 1.24:1 | accessibility | Decorative. The dots and the text carry the meaning. |
| Inline "CSV" and "Method" links are 27 × 18 px | accessibility | Exempt (inline in a sentence). Axe agrees. |
| Axe "needs review" on code blocks and empty board tables | Axe | False positives (scrolled backgrounds; tables empty without swarm work). |
| Skip-link focus differs on the 404 page | design-critique | Harmless in current browsers. |
| Phone header wraps to two rows | frontend-design | A single row would need smaller type or a menu, and both are worse. |
| A per-result preview picture when a result link is pasted | virality | Needs a server or one static page per accepted row. See "For the main session". |
| Copy skills' stock advice to add urgency, social proof or "join thousands" | copy-diagnose, brand-review frameworks | **Overruled by the honesty rule.** No skill output here recommended any, and none will be added. |

## For the main session

### Decisions only you or the owner can make
1. **Levers the honesty rule blocks** (the research's estimate of their reach and trust cost). I recommend keeping the rule on every one:
   - **Ranks or percentiles.** This is the biggest single loss of reach. It's the brag behind Speedtest and Geekbench. Here it would also misstate the science: under 3 everything is honest, and closer isn't better.
   - **Live counters.** They need telemetry, which breaks "nothing is sent without a click".
   - **Auto-posting or pre-filled posts.**
   - **Share or referral rewards.** They invite fake rows.
   - **Invented scarcity or urgency.**
   - **Testimonials.** Early testers are friends.
   - **Team leaderboards.** They skew the record.
2. **Contributor badge** ("Row 14 on the record", no count or rank). Folding@home and BOINC used signature images. BRAND.md says "no badges". Decide whether a badge that someone *else* puts in *their* README counts.
3. **Change 2 moves the source line under the button.** Reversible by moving one `<div>`. Say if the brand's "every chart carries its source line" means *directly* under the dots.
4. **Dark theme reads as an "AI default"** to the frontend-design skill (near-black + one vermilion). Light is the identity, so I left it.

### Work that needs the main session (hosting, build or a new page)
5. **Merge to `main` before any preview is tested.** The preview image URL is `raw.githubusercontent.com/honestweights/honest-weights/main/brand/social-card.png`, so previews show the right card only from `main`. After publishing, check the page with a preview debugger (opengraph.xyz, or by pasting it into Discord or Slack).
6. **Upload `brand/social-card.png` as the GitHub repository's social preview** (Settings → General → Social preview), and set the About website once the site is live.
7. **Render `brand/social-card.png` in CI** from the SVG (the research's lever 1). It's made by hand today, and it is the picture behind every preview.
8. **A static page and card per accepted row**, and **a page per missing chip maker** (research levers 4 and 5). Each is a generated file in build-ledger plus a picture renderer.
9. **Share text in proportional fonts.** `shareText()` draws a 46-character line of `-` with `O` and `X`, and an axis row under it. In Slack, Discord, iMessage and X's proportional fonts the axis row no longer lines up. Options: drop the axis row (the figures are on the next line anyway), or use fixed-width glyphs as Wordle did. I didn't change it because it was a deliberate design decision with a test around it.
10. **README live link** (research lever 2): the exact line is in the table above. Add it the day the site goes public.
11. `review/screenshots/` is about 30 MB of JPEGs. Consider leaving `review/` out of `main`.

### Launch plan (OUTREACH.md), from the research. Recommendations, not edits
- **Title the launch post with the finding plus ordinary hardware.** For example: "[N] machines from [K] chip makers ran the same AI model; honest ones landed within [x], one changed word landed at 40". Fill it from the ledger on the day. Don't use the tool's name as the title. Evidence: 345/495/331/283 points against 1–60.
- **Stay present about 8 hours, not 4 to 6.** Half of all comments arrive within 7.2 hours (41,301 Show HNs).
- **Prepare the "what about my card?" reply**, with a direct link to the missing-group page (lever 5). It came up as the top comment in comparable threads.
- **Host the write-up on the site with its own card**, so posts in places other than HN carry the real chart.
- Nothing here changes stage gates A–E. The research supports "launch the finding, not the tool" and "wait for several chip makers".

---

## Done: what was executed and how it was checked

| Commit | Change |
|---|---|
| `f60af66` | 1. A shared link opens on the result, names the machine, and offers "Measure yours"; a finished run moves focus to its result |
| `031fd1d` | 2. The front page's button sits straight under the chart; the caption says "one measurement" |
| `115883f` | 3. Link-preview tags on the front and measure pages (new test: tags present, the image is the repository's 1280 × 640 card, and no figures in the preview text) |
| `7825e29` | 4–6. The stake in the lede; drifted counts removed; the README's old table replaced by a pointer to the record; figure-free alt text; "on loan", "slip" and "earned" gone; the costs say "this computer" |
| `f87bd75` | 7. "Share…" opens the device's share menu, where there is one |
| `545e0de` | A fix found in the after shots: focusing the shared result's heading drew a ring on page load. Headings and regions with `tabindex="-1"` now take focus without one. |

**Tests:** 50 (49 before, plus the preview test), passing after every commit. One intermittent failure, *not* caused by these changes as far as I can tell, but worth knowing: `test/swarm.test.mjs` "a checker that approves drafts without running the model is caught by honest ones" failed 2 times in about 66 full runs at the head of this branch (each time after about 8 s), and 0 times in 30 full runs plus 20 isolated runs at `99f122d`. Both failures came while screenshots or other runs were loading the machine. The test exercises swarm scheduling, which nothing here touches (`lib/` and `coordinator.mjs` are unchanged; the only test file changed is `ledger.test.mjs`). The commit `545e0de` went in on a run where it failed; every run of that tree since has passed. **For the main session:** it looks like a timing-sensitive test under load.

**Checked in the browser** (the built-in browser, and Chromium through Playwright):
- A shared link opens with the result's top at 24–25 px, heading focused, no ring. The verdict reads "Apple M4 agrees with the others.", and "Measure yours" leads to the H1 and costs.
- The front-page button is on the first screen at 1280 × 860 (y ≈ 612–658) and at 375 × 812 (`after/front-*-fold.jpg`).
- "Share…": hidden in desktop Chromium, which has no `navigator.share`. With a stand-in share function at phone size, it is shown, passes the same text as "Copy as text" plus a `?r=` link, says nothing on cancel, and that link opens on the result.
- **Axe after:** identical to before, 0 violations on every page and state (`axe-after.json`, `axe-after-summary.txt`). Keyboard: the front-page button is now stop 7 (was 10), and every stop has a ring.
- No sideways scroll at 320 or 375 px. Dark and light checked in the after shots. No new motion, so reduced motion is unaffected.

**Not checked:** a real phone's share sheet; how the preview looks on each network (that needs the site public and this work on `main`); Safari and Firefox; a screen reader by hand.

**Screenshots:** `screenshots/before/` and `screenshots/after/`, with the same file names: every page × light/dark × desktop/phone (full page), plus `-fold` first screens for the front page, the measure page, its result and outside states, and `measure-shared` (a shared link; its "before" was taken from `99f122d` served as static files).

---

## Second scope: keep the big ambition visible (from the main session, on the owner's word)

Source: `/Users/paddy/moonshots/VISION.md`, a fixed decision like BRAND.md. Its rules: an ambitious goal with honest status; show the gap in real numbers; no token, hype, waitlist or countdown; open always. Status comes from data wherever data exists.

### 8. A "Where this is going" page, `public/vision.html`
- **Evidence:** VISION.md ("How the vision shows up"). There is no such page today. The front page's "What comes next" covers only rung 2.
- **Change:**
  - New page, same template as the others: header, nav, footer, `site.js`.
  - The H1 is "Where this is going". Under it, the goal sentence from VISION.md, set in the serif at title size and introduced as "The goal:".
  - Then "Why trust is the missing piece" (three short paragraphs), then "The ladder": an ordered list of five rungs.
  - Each rung has a status in words (*Done*, *In progress*, *Not started*), what it means, how we'll know it's reached, and the evidence. A dot shows the status, in the same dot language as the measuring steps (filled = done, heavy ring = in progress, muted ring = not started). There is no vermilion, because nothing on this page is "the one that's off".
  - **Rung 1 is generated.** A new block `rung-one` in `recordView` (`public/ledger-view.js`) works out the four makers' graphics from the ledger. NVIDIA, AMD and Intel are on the record when they are absent from `ledger.wanted`; Apple, when a row has `kind: gpu` and an Apple label. It also counts the rows that came from an issue, that is, measured by someone outside the project. The status word is generated too: *Done* only when all four makers are on the record from outsiders' rows. Today it reads "In progress. Graphics from 1 of 4 makers on the record: Apple. Not yet: NVIDIA, AMD, Intel. Rows sent in by people outside the project: none yet."
  - Rungs 2 to 5 are written by hand, because no data exists for them. Rung 2 is *Not started*: the software exists and was tested on one Mac, and the rung opens on VISION.md's evidence conditions, which are listed. Rung 3 is *Not started*: the private-pool levers are in the code, but no payments are built. Rungs 4 and 5 are *Not started* and say they are **open research problems**.
- **Affects:**
  - `scripts/build-ledger.mjs`:
    - a new `visionPageText()`, which is `applyToPage(vision, ledger, ['rung-one'])`, added to `recordFiles()`, so **the staleness test covers the new page automatically**;
    - `pageText()` (the front page) must now pass the list of its own parts, because `applyToPage` with no list requires every block and would throw on the front page, which has no `rung-one`.
  - `public/ledger-view.js` (new block), `public/style.css` (a new `.ladder` class, used nowhere else), `public/vision.html` (new).
  - Name test: the name appears only between `<!-- name -->` comments, and `withName` is applied.
  - Host test: links only to `github.com`.
  - Coordinator: serves `public/*.html` already (`serveStatic`), so `/vision` works with no change.
  - Phone, dark and reduced motion: no motion; dark comes from the tokens; to be checked at 375 px.
- **Conflicts and cautions:** VISION.md's own text makes three claims the honesty rule would not let the site print without a source. On the page I left them out or reworded them, and recorded them for the main session:
  1. "gaming PCs and laptops together hold more AI computing power than any single company's data centres" is unsourced.
  2. "Every volunteer-AI project so far has stalled on that, or turned into a token scheme" is a sweeping claim about others.
  3. "Nobody has solved them [rungs 4–5]" is contestable. Splitting a model across volunteers' machines has been demonstrated (Petals, 2022), and verifiable-inference schemes exist in research (I believe TOPLOC, 2025; *not verified here*). The page says "open research problem" and nothing more.

  "The one piece nobody else has" is also left out. The page says "the piece everything else rests on" instead.

### 9. Linked everywhere
- **Change:**
  - A "Where this is going" link in the footer of all eight pages (front, measure, vision, 404, source, lending, job, board).
  - On the front page, one line at the end of the record section: "This record is the first step toward a much larger goal. Where this is going." The last three words are the link.
  - **Not in the main nav.** The design critique's phone check showed the four nav links fill one row at 375 px, with about 45 px to spare. A fifth would wrap to a third header row and push the headline down. The footer and the record section reach it without that cost.
- **Affects:** eight HTML files, footers only, plus one line in `#record` (outside every generated region). A new test checks that every page's footer links `vision.html`.

### 10. README: the goal sentence and the ladder, under the first screen
- **Change:**
  - A new section "## Where this is going" straight after the opening paragraphs, before "The record so far". It holds the goal sentence, then the five rungs as a short list with each one's status, then a link to the page.
  - Rung 1's line is generated into a new README region `<!-- ledger:ladder -->` by `applyToReadme`, which now fills two regions and throws if either is missing (the same guard as now).
  - The link points to `public/vision.html` in the repository until the site has an address. That's for the main session to swap when the site goes public.
- **Affects:** `README.md`, `public/ledger-view.js` (`applyToReadme`, `readmeLadder`). The staleness test covers it through `readmeText()`.
- **Conflicts:** the research says to lead with the finding. The README's first screen still does (the card image with the headline and the chart, and the opening paragraph). The ambition comes straight after, as VISION.md asks.

### 11. The tone rule, tested
- **Change:** a test fails if `vision.html` or the README says "we are building", "we're building", "waitlist" or "countdown". "Token" is allowed only in "no token".
- **Skills:** run the copywriting skill (copy-diagnose, plus copy-proof-check for the claims) and the Marketing brand-review on the new page's copy. Their output goes in `07-vision-copy.md` and `08-vision-brand.md`. Then the design critique and the Axe scan on the built page.

---

## Skills used and what each changed

All the skills asked for are in this session's skills list. One of them could not run as designed:

| Skill (as listed) | Ran? | What it found | Change it led to |
|---|---|---|---|
| `design:design-critique` | Yes (`01-design-critique.md`) | Shared link opens four screens above the result (critical); front-page button below the first screen; shared verdict doesn't name the machine; focus stays on Start after a run | Changes 1, 2; part of 1 (focus) |
| `design:accessibility-review` | Yes (`02-accessibility-review.md`) | Nothing failing WCAG 2.1 AA. One advisory: move focus to the result | Part of change 1 (focus), and the ring fix in `545e0de` |
| `design:ux-copy` | Yes (`03-ux-copy.md`) | A dead end on a shared result; the shared verdict; "your graphics card" vs "this computer"; "On loan" | Changes 1, 6 |
| `frontend-design:frontend-design` | Yes (`04-frontend-design.md`) | Follows the skill's principles. Its "AI default" traits found here are all brand-fixed (dark near-black + vermilion, hairlines, mono figures, middle dots); first-screen order | Change 2; the rest recorded for the main session, not changed |
| `axe-accessibility:mcp-audit` (the Axe audit) | **Listed, but could not run as designed.** It needs the Axe MCP server's `analyze`, `igt` and `remediate` tools, and that server failed to connect ("Connection closed") all session. I loaded the skill to confirm it has no fallback. | — | Instead, **axe-core 4.10.2** (the engine the Axe server wraps) ran directly in Chromium, plus a scripted keyboard walk: 0 violations before and after (`axe-*.json`). This is a stand-in, not the plugin. It has no AI-assisted rules and no Intelligent Guided Tests. |
| `marketing:brand-review` (the Marketing plugin's brand-voice review; the plugin calls it brand-review) | Yes (`05-brand-review.md`) | Drifted hand-written figures; the old name; "slip", "earned"; "Each dot is one computer's result" | Changes 5, 6 |
| `copywriting-kit:copy-diagnose` (Website Copywriting & Positioning) | Yes (`06-copy-diagnose.md`) | Message order (button late; shared view has no next step); the stake missing from the lede; one drifted claim; one inexact caption | Changes 1, 2, 4, 5 |
| Research (an agent, not a skill) | `virality-research.md` | Link previews missing; the shared-link landing; share sheet; launch titles; levers the honesty rule blocks | Changes 3, 7, and the "For the main session" list |

---

## Done: the second scope (the vision)

| Commit | Change |
|---|---|
| `2681f6c` | 8 and 10. `public/vision.html`: the goal, why trust is missing, and the five-rung ladder. Rung 1 is generated by `build-ledger` (`rungOne` in `ledger-view.js`, block `rung-one`, `VISION_PARTS`). The README gets "Where this is going" under its first screen, with rung 1's line generated into `<!-- ledger:ladder -->`. The graphics patterns now live in one place (`GRAPHICS`) for both the "still wanted" list and rung 1. New test: rung 1's words from the real ledger and from four synthetic cases (an AMD *processor* is not AMD graphics; four makers on the record but not all from outsiders is still *In progress*; *Done* only when each maker came from outside). |
| `154a44a` | 9 and 11. A footer link on all eight pages, and one line at the end of the front page's record section. Not in the main nav. New test: every page's footer links the vision page, and VISION.md's tone rule holds in `vision.html` and the README. |
| `b3b047d` | VISION.md was made precise mid-task, from `reports/Technical frontier for Honest Weights.md`. The page and README now say exactly where rung 4 stands (Petals; Prime Intellect "says"; nobody has done both on volunteers' everyday machines), what the record adds over data-centre measurements, and "a crude lie". Copy, proof and brand checks of the page are in `07-vision-copy.md`, `08-vision-brand.md` and `vision-draft.md`. |

**Tests:** 52 pass (50 + 2 new). The staleness test now covers `public/vision.html` (checked by hand-editing rung 1 to "two of the four": the test failed with "public/vision.html is out of date", and the edit was restored). The README's new region is guarded the same way: a README without `ledger:ladder` stops the build.

**Checked:**
- In the built-in browser: the front page's record line → the vision page; its title gets the name.
- Axe on `vision.html` and the front page, light and dark, 1280 and 375: 0 violations. Keyboard: 12 stops on the vision page, every one with a ring.
- No sideways scroll at 320 px; `/vision` and `/vision.html` are both served.
- Screenshots: `screenshots/after/vision-*` (there is no "before", because the page is new). Every other "after" shot was retaken, because every footer changed.

**Design critique of the new page (in brief):**
- The H1, then the goal in the serif at title size, reads as the aim, not a boast.
- The ladder is the quiet hero: a hairline with five dots, the heavy ring on rung 1, light rings above. There's no vermilion, because nothing is "off".
- Status comes first in each rung, so the honest position is read before the description. On a phone it is a long single column with no crowding.
- The one ink button sits at the end: "Measure this machine", the only action that moves rung 1 today.

**For the main session, from this scope:**
1. VISION.md still says "The world's gaming PCs and laptops together hold more AI computing power than any single company's data centres". The technical-frontier report doesn't source it, so it is kept off the site and the README.
2. The report says "several sentences in VISION.md and the README now overstate novelty or understate known gaps". I aligned only the new sections. The README's older sentences ("a dishonest machine stands out", "No machine is trusted, including yours") and the front page's "so a computer that lies stands out" were not reworded against the report's list of holes (steering within 3 nats, checkers copying each other, collusion without a trusted node). That's a separate pass.
3. The README links the vision page as `public/vision.html` (the source file) until the site has an address.
4. VISION.md says "linked from the front page". Done as one line at the end of the record section, not in the nav (the phone nav is full). If the owner wants it higher, the "What comes next" section is the other natural place.

---

## Third scope: making the claims precise (from the main session, after the technical-frontier study)

Sources: the updated `/Users/paddy/moonshots/VISION.md`, and rows 1–6 of "For the main session" in `/Users/paddy/moonshots/reports/Technical frontier for Honest Weights.md`. The ambition is unchanged; only the claims change.

### 12. Vision page and README vision section match VISION.md's new wording
- **Change:**
  - "Why trust" paragraph 3 becomes VISION.md's: "starts with a piece nobody else has published: an open, growing record of how far honest everyday machines disagree…". Researchers measured this on data-centre cards; nobody has for the machines people own. "A crude lie stands out at once, and subtler ones can be counted."
  - **One honest-status adjustment.** VISION.md continues "across Apple, Intel, AMD and NVIDIA, laptops and desktops, measured by strangers". Today the record has graphics from Apple only and no rows from strangers (rung 1, generated). Stated in the present tense on the page, that would describe the goal as if done, which VISION.md's own rule forbids. So the page says the record is *meant* to span them, and points to rung 1 for where it stands.
  - The Petals and Prime Intellect sentence and the stepping stone are already on rung 4 (`b3b047d`). Rung 5 now points to the same sentence rather than repeating it.
  - The README vision section: "a lie stands out" becomes "a crude lie stands out at once, and subtler ones can be counted".
- **Affects:** `public/vision.html` (outside the generated `rung-one` region), `README.md` (outside `ledger:` regions). Tests: the tone test (no "we are building"); the goal-sentence test is unchanged.

### 13. README claims, rows 1–6, word for word
- **Rows 1–3** go in "Checking language-model output":
  - Row 1 replaces the "small amount of steering" sentence.
  - Row 2 replaces "The runner-up token is what stops a lazy checker…".
  - Row 3 is a new sentence crediting Token-DiFR (Karvonen et al., ICML 2026; arXiv 2511.20621) and Prime Intellect's TOPLOC (arXiv 2501.16007), placed before "How far honest machines differ". The README links both papers.
- **Row 4:** two sentences after "The browser model uses the same limits…".
- **Row 5:** the limits bullet gains "all of them drafts written on one Apple M4", plus four new bullets (steering at any number of positions; a cheaper quantised copy usually passes; a 3–10 retry costs a writer nothing; checkers' results not sealed).
- **Row 6:** the report quotes "No node is trusted: every result is checked by other nodes before it counts." That sentence isn't in this branch's README. The equivalent is "No machine is trusted, including yours." in "What comes next", and it has the same contradiction with the trusted-node section. It becomes: "No volunteer's machine is trusted, including yours: every result is checked by other nodes before it counts, and nodes the operator runs audit the checkers."
- **Affects:** `README.md` only, outside the generated regions. The staleness and name tests apply.

### 14. The method page carries the same credit and limits
The "method page" is the front page's "How it's measured, and why" (`#how`, which every source line's "Method" links to), plus the column definitions in `#record`.
- **Changes**, in the site's plainer words (ux-copy pass: "word" for "token", "when the model always takes its most likely next word" for "at temperature 0"; nothing added or dropped):
  - The "Same runner-up" definition drops "cannot guess it out of 150,000 possibilities", and says it's hard to name without running the model, and that how often a much smaller model guesses it hasn't been measured.
  - A credit paragraph names Token-DiFR and TOPLOC with links.
  - "Two limits to know" becomes "Limits to know", a list. It holds the steering gap and the planned cap; collusion caught only while the operator's checker is online (existing); a cheaper quantised copy usually passes; a 3–10 retry is free; checkers' results aren't sealed; browser and native nodes never check each other, and the browser model's limits are a guess.
- **Affects:**
  - `public/index.html`, outside the generated regions.
  - **The host test:** `arxiv.org` is added to its list of outbound links that need no "contacts" entry, as with `github.com` and `localscore.ai`. The page doesn't contact it; it's a link a person may follow.
  - Phone: the list is plain text.
- **Conflicts:** none. The honesty rule asks for exactly this.

### Done (third scope)
- Changes 12–14 are applied. `README.md` takes rows 1–6 word for word. The one exception is row 6, which targets a sentence this branch doesn't have; it's applied to the equivalent sentence, "No machine is trusted, including yours." The method section on the front page carries the same credit (Token-DiFR, TOPLOC, linked) and a six-item "Limits to know" list, in the site's plainer words.
- The vision page uses VISION.md's new wording. "Across Apple, Intel, AMD and NVIDIA … measured by strangers" became "meant to span …", because rung 1 shows the record isn't there yet.
- **A new test** checks that the README and the front page credit Token-DiFR and TOPLOC, name the known gaps (not sealed, a free retry, a more heavily quantised copy), and never again say "small amount of steering", "cannot guess it…", or "No node/machine is trusted". `arxiv.org` was added to the host test's list of outbound links.
- **Tests:** 53 pass. **Axe:** 0 violations across all 40 scans, including the front page and vision page after these edits. The after screenshots of the front page and vision page were retaken.
- **For the main session:** report rows 7–11 concern VISION.md and were already applied there. The front page still opens "so a computer that lies stands out", and its method section says "anything beyond it was not written by the model". Both are true of crude lies within the new limits list, so they were left as they are. Say if you want them to carry "crude" too.
