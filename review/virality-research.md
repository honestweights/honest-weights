# How Honest Weights could spread: research for the site and launch review

Researched 7 December 2026. This note builds on `OUTREACH.md` and the notes in `research_notes/` and doesn't repeat them. The main points it inherits: popularity comes mostly from one large broadcast (Goel et al.), so launch the finding rather than the tool, and the honesty rule is fixed. Points marked **judgement** are mine. Everything else has a source.

## The short version

1. **The single biggest gap is mechanical, and it's cheap to fix.** None of the site's pages has Open Graph or Twitter tags. A pasted link shows no picture on Discord, Slack, Bluesky, Reddit or LinkedIn, and on X it shows almost nothing. The 1280×640 social card already exists (`brand/social-card.png`), but no page refers to it.
2. **Shared results can't preview themselves.** A shared result is `measure.html?r=…`. Link crawlers don't run scripts, so every shared result previews as the same page. Showing the person's own dot needs a separate static page for each result. That works on GitHub Pages, but only for rows that have been accepted.
3. **On Hacker News the title carries everything.** It shows a title and a domain, with no picture. In 2024–26, titles that named the reader's own hardware or stated a finding scored 283 to 495 points, while bare "benchmark" titles scored 1 or 2.
4. **The tools that spread best gave each result its own public address.** Examples are Speedtest's result ID and image, and Geekbench Browser's indexed pages, which the press mines. Honest Weights can do the same with an accepted row.
5. **The honesty rule costs real reach in one place: bragging.** Speedtest, Geekbench and 3DMark spread on numbers that say "mine is better". This project's verdict is closer to pass or fail. The honest replacement is pride in contributing, such as "the first AMD card on the record". The evidence for that is weaker, but it fits the project.

---

## 1. How comparable tools share results

| Tool | The exact mechanic | Evidence that it drove spread | Lesson for Honest Weights |
| --- | --- | --- | --- |
| **Speedtest.net** | Each test gets a result ID. "Share this result" copies a permanent link, and the results history offers "a sharable result image" for each test. A community library builds the image address as the result ID plus `.png`. ([Speedtest help](https://speedtest.zendesk.com/hc/en-us/articles/203845350-How-can-I-view-previous-test-results); [Freshdesk guide](https://internetservices.freshdesk.com/support/solutions/articles/5000712508-speedtest-reporting-your-results); [hex.pm library](https://preview.hex.pm/preview/speedtest/show/lib/result.ex)) | No primary source shows that shared images drove growth (the earlier notes found the same gap). Rival tests copy it: ThinkBroadband gives each result a permanent page plus a PNG and a "-mini.png" ([example](https://www.thinkbroadband.com/speedtest/1594472270432627455)). | Each result needs a permanent address and a picture. The number is the brag. |
| **Wordle** | A text grid of emoji that doesn't give the answer away. A player in New Zealand invented it by typing emoji, and the creator then built it in ([The Spinoff](https://thespinoff.co.nz/media/13-01-2022/those-coloured-boxes-on-twitter-are-new-zealands-fault); [Game Developer](https://www.gamedeveloper.com/marketing/josh-wardle-reflects-on-the-the-unconventional-road-to-wordle-s-success)) | About 1.2 million grids were shared on Twitter from 1 to 13 January 2022, while players grew from about 300,000 to over 2 million (company figures, from earlier notes). There was also a "Not Wordle" backlash against the saturation ([Know Your Meme](https://knowyourmeme.com/memes/subcultures/wordle)). | Plain text works where previews don't, such as HN comments, Discord and Matrix. The site already has this in `shareText()`. |
| **Geekbench Browser** | Each uploaded run becomes a public, indexed page with the device, its parts and scores. | The press mines it. "Spotted on Geekbench" is a recurring headline for unreleased phones ([GSMArena](https://m.gsmarena.com/nothing_phone_3_spotted_on_geekbench_ahead_of_launch-news-68399.php); [Notebookcheck](https://www.notebookcheck.net/Saddled-with-outdated-Samsung-Exynos-silicon-Galaxy-A37-surfaces-in-early-benchmark-before-rumoured-spring-2026-launch.1172264.0.html)). Faked uploads also happen. | A public, searchable page per row lets journalists and searchers find the record by chip name. Human review is the guard against fakes. |
| **EFF Cover Your Tracks** (formerly Panopticlick) | A personal result ("unique among the N tested in the past 45 days") on the results page itself, with no sharing feature found. | The 2010 headline finding (84% of configurations unique) carried the press coverage ([Poynter](https://www.poynter.org/?p=103050); [EFF](https://www.eff.org/press/releases/find-out-how-online-trackers-follow-you-web-effs-cover-your-tracks-tool)). | Here the finding spread, not the individual results. That supports "launch the finding". |
| **Have I Been Pwned** | A personal verdict ("Oh no — pwned!"), with no share button found. | It launched in 2013 with 5 breaches and grew through the press: morning news shows read out its address and briefly knocked it offline ([TechCrunch](https://techcrunch.com/?p=2010590); [Wikipedia](https://en.wikipedia.org/wiki/Have_I_Been_Pwned%3F)). | It spread by being the neutral reference people are sent to, with no sharing mechanic at all. |
| **LocalScore** (Mozilla) | Submitting is optional ("Optionally submit your results to our public database"), and results are browsed by model or by chip ([blog](https://www.localscore.ai/blog)). The launch post mentions no per-result pages or cards. | Show HN in April 2025 scored 124 points ([HN 43572134](https://news.ycombinator.com/item?id=43572134)). Commenters asked for statistics grouped by hardware. | This is the closest prior art: a public database plus a leaderboard, without much sharing. |
| **Folding@home / BOINC** | "Signature images": a live statistics picture for forum signatures, served from a URL with the user ID in it ([BOINC stats](https://boinc.berkeley.edu/central/stats.php); [Tom's Hardware guide](https://forums.tomshardware.com/threads/folding-home-sig-image-guide.1156098)). Teams compete. | In 2020 teams were a large draw: more than 250,000 teams, and Linus Tech Tips was thanked for helping scale the servers ([The Register](https://www.theregister.com/2020/04/14/reg_teams_top_1000_foldingathome_coronavirus/); [F@h 2020 review](https://foldingathome.org/news/2020-in-review-and-happy-new-year-2021)). Anderson says contests give a boost that fades ([CACM](https://cacm.acm.org/?p=224780)). No study isolates the signatures. | A small embeddable "I'm on the record" picture is the honest version. Teams belong with lending, later. |
| **README badges** | shields.io images in READMEs. | shields.io serves over 1.6 billion images a month ([contributing.shields.io](https://contributing.shields.io/)). Trockman et al. found badges are read as signals of quality, in 46% of npm packages ([ICSE 2018](https://www.cs.cmu.edu/~ckaestne/pdf/srcicse18.pdf)). No evidence was found that badges bring traffic. | A badge is cheap but low-leverage. |
| **Spotify Wrapped** | One share card per "data story", sized for social stories. | 500 million+ shares and 200 million+ engaged users in the first day of 2025 (company figures, counting screenshots too) ([TechCrunch](https://techcrunch.com/2025/12/04/spotify-says-wrapped-2025-is-its-biggest-yet-with-200m-users-in-its-first-day)). | It works because it's about identity and once a year. Honest Weights has no such moment. Don't expect Wrapped-like rates. |

**Judgement:** the pattern that fits best is Speedtest's mechanic (address plus image) combined with Geekbench's reach (indexed pages that the press can find). Wordle's text format is the fallback for places without previews.

---

## 2. Link previews

| Where | What a pasted link shows | Notes |
| --- | --- | --- |
| **Hacker News** | Title and domain only, with no picture ([HN domain display](https://news.ycombinator.com/item?id=5076484)) | The title and the first screen of the page do all the work. |
| **Reddit** | A thumbnail taken from `og:image` when the post is made. It isn't fetched again afterwards ([Mojang bug report](https://bugs.mojang.com/browse/WEB-646); one unverified blog) | Get the image right before posting. |
| **X** | Since October 2023, `summary_large_image` cards show the image and domain without the headline ([TechCrunch](https://techcrunch.com/2023/10/05/x-cuts-headlines-from-link-previews-as-musk-wants-users-posting-directly-on-the-platform)) | The image has to explain itself in words. The card already does: "Honest computers disagree a little. A lie disagrees a lot." |
| **Bluesky** | The app that writes the post fetches the OG tags and stores the card in the post, with a thumbnail limit of about 1 MB ([guide](https://htmlcsstoimage.com/features/og-images-for-bluesky)) | Tags must be in the static HTML, not added by scripts. |
| **Mastodon** | Every instance fetches the page itself, which can mean hundreds of requests ([itsfoss](https://itsfoss.com/news/mastodon-link-problem/); [The Register](https://www.theregister.com/2024/05/06/mastodon_delays_fix_ddos/)) | Static GitHub Pages copes with this easily. |
| **Discord** | Reads `og:title`, `og:description`, `og:image`, `og:site_name`, `twitter:card` and `theme-color`. It falls back to `<title>` and the description. Declaring `og:image:width` and `og:image:height` saves a fetch ([Discord docs](https://docs.discord.com/developers/link-previews/overview.md)) | Add `theme-color` in the brand ink colour. |
| **Slack** | Slackbot unfurls `og:title`, `og:description` and `og:image`. Guides say it reads only the first 32 KB, doesn't follow redirects for images, and needs absolute URLs ([Slack docs](https://docs.slack.dev/messaging/unfurling-links-in-messages/); [guide](https://whitep4nth3r.com/blog/level-up-your-link-previews-in-slack/)) | Put the meta tags near the top of `<head>`. |
| **LinkedIn** | Images at least 1200×627 (1.91:1), under 5 MB ([LinkedIn help](https://www.linkedin.com/help/linkedin/answer/46687)) | 1280×640 is close enough. |

**The minimum set for every page:**
- `og:title`, `og:type`, `og:image` and `og:url` (the four required properties, from [ogp.me](https://ogp.me/))
- `og:description` and `og:site_name`
- `og:image:width` 1280, `og:image:height` 640, and `og:image:alt`
- `twitter:card` set to `summary_large_image`
- `theme-color`

Use absolute `https://` URLs everywhere. On a GitHub Pages project site, that means the full `https://<user>.github.io/<repo>/…` path.

**Per-result previews on GitHub Pages: possible, with one limit.** The host is static and crawlers don't run JavaScript. So `?r=` links can only ever show the site's general card. The workable design (**judgement**):
- When a row is merged, the existing Actions workflow writes a page and a picture for it, `/r/<row-id>/index.html` and `/r/<row-id>.png`.
- The picture is `cardSvg()` with that row's dot highlighted, made into a PNG in continuous integration (CI). Today the PNG is made by hand.
- The page's title is the machine and the figure, for example "Apple M4, Safari: landed 0.8 (honest up to 3)".

Results that haven't been accepted keep sharing as text plus the general card. This fits the honesty rule: only reviewed rows get a page.

---

## 3. The README as a landing page

- In a study of 1,149 academic AI repositories, the features that best separated popular from unpopular ones were links to other repositories in the README, the number of images in it, and having a licence. This is correlation ([Fan et al. 2021](https://arxiv.org/abs/2010.02472)).
- A study of 1,950 READMEs found that popular projects use lists, images and links ([Venigalla & Chimalakonda 2022](https://arxiv.org/abs/2206.10772)).
- I found no study of GIFs or README length on its own.
- Practitioner advice for HN is to link the repository, whose README "acts as the landing page" (earlier notes; [Markepear](https://www.markepear.dev/blog/dev-tool-hacker-news-launch)).
- GitHub social preview: 1280×640 is best, 640×320 the minimum, under 1 MB, and PNG transparency is supported. Without one, links show the owner's avatar ([GitHub docs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)).

**Judgement on the current README:**
- Its first screen is good: the image, a one-line pitch, an honest status, and the AI disclosure.
- What's missing is a live "Measure your machine" link above the fold. Today it says "Start the site (see 'Try it')".
- The repository's About box needs its Website field set. That puts the link above the file list, which is where GitHub visitors look first.

---

## 4. Launch posts in 2024–26: what worked and what failed

All figures were read from the HN Algolia API on 7 December 2026.

| Score | Title | Pattern |
| --- | --- | --- |
| 495 | [How I topped the HuggingFace open LLM leaderboard on two gaming GPUs](https://news.ycombinator.com/item?id=47322887) | A finding, with ordinary hardware in the title |
| 345 | [Defeating Nondeterminism in LLM Inference](https://news.ycombinator.com/item?id=45200925) (a story, not a Show HN) | A write-up on this project's exact topic |
| 331 | [Llmspeed – feel how fast a local LLM runs before you buy the hardware](https://news.ycombinator.com/item?id=50127979) | The reader's own decision, a demo straight away. Top comment: "Shame they are not including … my RX580" |
| 283 | [Find the best local LLM for your hardware, ranked by benchmarks](https://news.ycombinator.com/item?id=48146369) | "Your hardware" |
| 124 | [LocalScore – Local LLM Benchmark](https://news.ycombinator.com/item?id=43572134) | The closest prior art, a plain tool name |
| 89 | [DesignArena – crowdsourced benchmark for AI-generated UI/UX](https://news.ycombinator.com/item?id=44542578) | Crowdsourced benchmark |
| 60 | [A new benchmark for testing LLMs for deterministic outputs](https://news.ycombinator.com/item?id=47950283) | Same topic, vague title |
| 1 | [WebGPU vs. CPU Benchmark – see how much faster WebGPU is for you](https://news.ycombinator.com/item?id=46828172) | A browser benchmark, posted with no finding |

What holds across these, and timing:
- **The common thread (judgement):** a concrete claim, or the reader's own hardware, in the title, with the demo or finding on the first screen.
- **What failed:** bare tool names, browser benchmarks with nothing to say, and vague "a new benchmark" titles.
- **Attention fades fast.** The median Show HN gets 2 points. For launches that do get traction, half of all comments arrive within 7.2 hours and 90% within 26 ([jonno.nz, 41,301 launches](https://jonno.nz/posts/your-show-hn-dies-in-7-hours/)). That fits the earlier "stay present for four to six hours", but suggests closer to eight.
- **"What about my card?" will come.** The Llmspeed and LocalScore threads both show it. That is exactly what Honest Weights' request answers.

---

## 5. Recruiting contributors

- **Specific, unique asks:**
  - MovieLens members contributed more when told their contribution was unique and when given specific goals. Later results were mixed ([Beenen et al. 2004](https://kilthub.cmu.edu/articles/journal_contribution/Using_Social_Psychology_to_Motivate_Contributions_to_Online_Communities/6470648)).
  - A follow-up tested showing members the value of their ratings to themselves and to others ([Rashid et al. 2006](https://mail.presnick.people.si.umich.edu/papers/CHI06/rashidAl.pdf); I didn't confirm its result).
- **The first reply matters.** A study of about 2.77 million first pull requests found most first responses were positive but slow, and suggests negative replies discourage people from coming back ([Assavakamhaenghan et al.](https://arxiv.org/abs/2104.02933)). A smaller analysis found speed alone made no difference ([Multitudes](https://levelup.gitconnected.com/how-to-create-a-better-first-time-contributor-experience-for-your-open-source-project-27300d6085ad)). **Judgement:** a warm, named reply matters more than a fast one.
- **Recognition:** social and reputation motives for contributing to open source have grown, and contributors' motives often become their own over time ([Gerosa et al. 2021](https://arxiv.org/abs/2101.10291)). Wikipedia barnstars raised top editors' productivity by 60% (earlier notes).
- **Credit tooling:** the all-contributors bot adds a person to a README table through a pull request ([allcontributors.org](https://allcontributors.org/docs/bot/overview)). It works, but a table of rows already exists here.
- **Good first issues** help with onboarding ([Alderliesten & Zaidman 2021](https://azaidman.github.io/publications/alderliestenCHASE2021.pdf)). They matter less here, because the main contribution is a row, not code.

---

## The ten highest-leverage honest changes, ranked

The ranking is my judgement. Effort assumes Claude does the build and the owner reviews it.

| # | Where | Change | Evidence | Effort |
| --- | --- | --- | --- | --- |
| 1 | Site | **Add the full OG and Twitter tag set to every page, pointing at the existing 1280×640 card with absolute URLs, plus `theme-color`.** Render the card's PNG in CI from the ledger, so it can't fall behind the record. | No page has the tags now. Every platform except HN reads them (§2). X shows only the image, and the card already says its message in words. | 2–4 hours |
| 2 | README | **Put a live "Measure your machine →" link in the first screen. Set the repository's About Website field. Upload the social preview.** | The README acts as the landing page for HN. Images and links correlate with stars (§3). GitHub shows an avatar without a preview image. | 30 minutes, once the site is public |
| 3 | Launch | **Title the write-up with the measured finding plus ordinary hardware or the reader's own machine. Host it on the site, with its own card showing the real chart.** | 345, 495, 331 and 283 points against 1 to 60 for tool-name titles (§4). HN has no preview, so the title does all the work. | The owner's writing, plus 1 hour to build the page |
| 4 | Site | **A static page for each accepted row (`/r/<id>/`), with its own card showing that dot in the cluster.** Link to it from the thank-you on the merge. | Speedtest's result ID and image. Geekbench pages are found by the press and by search. A `?r=` link can't preview (§1, §2). | 1–2 days |
| 5 | Site | **Pages for each missing group ("No AMD card on the record yet"), generated from the ledger, with their own card.** This is what "Know someone with an AMD card? Send them this" links to. | Uniqueness and specific goals (Beenen). "What about my RX580?" in the Llmspeed thread. Already decided in `OUTREACH.md`; the new part is a page and card for each gap. | Half a day |
| 6 | Launch | **Stay present for 8 hours, not 4 to 6. Have the "what about my card?" reply ready with a direct link to the right gap page.** Use a Sunday or Monday UTC slot. | Half of all comments arrive in 7.2 hours. "My card" comes up in every comparable thread (§4). | Owner time |
| 7 | README / repo | **A "First on the record" line for each chip maker, credited by name and permanent. Thank every row by name in the merge comment.** | Recognition (Gerosa; barnstars). The tone of the first reply (Assavakamhaenghan). | 1 hour, then ongoing |
| 8 | Site | **Make the share text paste cleanly:** wrap it in a code block when copied for Discord or Slack, and offer the phone's native share sheet. Keep it short. | Wordle's text grid travelled where pictures couldn't. HN comments and chat apps don't preview. | 1–2 hours |
| 9 | Launch | **Make the record easy to cite:** a stable page for each chip with a CSV and a one-line "how to cite". Pitch Phoronix and Jeff Geerling only once there is a finding. | Backblaze's "cite us" terms. Geekbench gets quoted by the press. HIBP grew as the reference reporters pointed to (§1). | 2–3 hours |
| 10 | README / site | **An optional badge for contributors ("Row 14 on the Honest Weights record") for their own README or profile.** It states a fact, with no count or rank. | Folding@home and BOINC signature images. shields.io's 1.6 billion images a month. Trockman on badges as signals. No evidence that they bring traffic, hence last. | 2 hours |

**Not ranked, because they're already decided or are weak (judgement):**
- A GIF in the README: there is a still image already, and the evidence is about images in general.
- A Discord server: an empty one looks dead.
- Product Hunt: the audience doesn't fit.

---

## Levers that would need the honesty rule relaxed

| Lever | Why it works elsewhere | What it would cost in trust |
| --- | --- | --- |
| **Ranks or percentiles** ("closer than 80% of machines") | This is the brag behind Speedtest, Geekbench and 3DMark. It's the biggest single loss of reach from the rule. | It would misstate the science: anything under 3 counts as honest, and being closer isn't better. It would invite people to game the record. UserBenchmark was banned from the main hardware subreddits over a biased-looking score. |
| **A live counter of runs** (including runs never submitted) | Social proof. | It needs telemetry, which breaks "nothing sent without a click", the project's central privacy claim. |
| **Posting automatically, or a pre-filled post on finishing** | Fewer steps to share. | Wordle's creator called auto-sharing "trashy". These communities treat it as growth hacking. |
| **Rewards for sharing or referring** (later, lending credits) | Dropbox. | It gives people a reason to submit fake rows, which spoils a record whose value is its honesty. Expected rewards also crowd out people's own motivation. |
| **Invented scarcity or urgency** ("only 10 NVIDIA slots") | A faster decision. | HN commenters would spot it within minutes. The true "first AMD card" hook already gives the same pull honestly. |
| **Testimonials** | Social proof. | Early testers are the owner's friends, so any quote is biased and would have to be disclosed. A reviewed row is better proof than a quote. |
| **Team leaderboards** | The Folding@home 2020 surge, and credit-driven retention on BOINC. | They reward many rows from the same hardware, which skews the record. Keep them for lending, if it ever happens. |

## What I couldn't confirm

- No published rate of shares per completed test for Speedtest, Geekbench or LocalScore.
- No study of README GIFs or length on their own.
- Whether LocalScore has a page for each result.
- How X shows headlines today (it removed them in 2023 and briefly brought them back in 2024).
- Bluesky's exact rule for choosing a small or large card.
