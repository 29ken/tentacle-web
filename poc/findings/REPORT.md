# Tentacle Web — proof-of-concept findings

Date: 2026-12-16 · Folder: `/Users/kenk/Developer/tentacle-web` (local only — not a git
repository, nothing pushed or published; the original `tentacles-app` repo was only read).

> **Follow-up, same day:** the two scoring questions this report raised — the double-stop
> score (B2) and the lopsided timing benchmark (part of B1) — were investigated in
> `SCORING.md`. B2 is fixed. The timing benchmark turned out to be mis-anchored rather
> than the scoring lopsided; the need to check timing on real devices stands. Numbers in
> this report that the fix changed are marked.

**Result: the proof of concept works.** All ten acceptance steps pass in a brand-new
browser profile with every non-static request blocked. A real piece is selected, its
notation renders, a real violin recording is graded live through a simulated microphone,
an on-device Performance Report is produced, saved, and still there after a reload — with
zero requests to any backend or external service.

The release is feasible. The two things that most need your attention before committing
to it are (a) live timing has to be verified on real devices with a real instrument — the
rhythm score moves a lot with a small constant latency error — and (b) the original
repository is currently **public** with the old credentials database still in its
history (section 9).

---

## 1. Acceptance criteria — pass/fail

Test: `node poc/scripts/acceptance.mjs` against the production build (`dist/`), headless
Chromium, mobile viewport 390×844, new profile, service workers blocked, every request to
another origin aborted and recorded, CSP violations recorded. Evidence:
`poc/findings/runs/minuet.json`.

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Open the application in a fresh browser | **PASS** | New profile: 0 localStorage keys, 0 service workers at first load |
| 2 | Enter without authentication | **PASS** | Lands on Home; tabs Home / Studio / Library / Progress; no sign-in prompt or credential field. The only first-run question is a local reading preference |
| 3 | Select a preprocessed real piece | **PASS** | "Minuet in G major, BWV Anh. 116" opened from the Library (timeline generated at build time by the Python parser) |
| 4 | Render its notation | **PASS** | 167 notes on 40 measures engraved, bar numbers 1–40 |
| 5 | Start playback and microphone-based grading | **PASS** | Mic opened, count-in and click running, live note counter advancing |
| 6 | Complete a performance with a simulated mic and a real violin recording | **PASS** | 64 s recording of the piece played to the app in time with its count-in; the run ended by itself |
| 7 | Generate a local Performance Report | **PASS** | Overall 84.4 · pitch 80.2 · rhythm 88.6; 8 metric tiles, recommendations, 40-measure heatmap, 3-bar practice plan, annotated sheet, 8 coverage rows (4 measured, 2 estimate, 2 not measured) |
| 8 | Save the results locally | **PASS** | Run in `localStorage` (`tentacle.history.v1`) with 167 per-note results, analysis and coverage; archived copy in IndexedDB |
| 9 | Reload and confirm persistence | **PASS** | Same run after reload; Progress → History shows the score, recommendations, heatmap, coverage and the annotated sheet |
| 10 | No backend or external API request required or attempted | **PASS** | 42 requests, all same-origin GETs of 24 static files, all 200. Other-origin attempts 0 · non-GET 0 · failed 0 · WebSockets 0 · CSP violations 0 |

"Empty cache and all non-static requests blocked": yes — the profile is created for the
run, and the page is additionally held to a same-origin-only Content Security Policy.

Two things a reader should know about how the test plays:

- On a first take the app offers a quick open-string **tune check**. The simulated player
  only has the piece to play, so the test presses the app's own "Skip". The check itself
  was not exercised.
- The same flow was repeated eleven more times — four variants of the Minuet take and
  seven existing exercise takes (scales, Twinkle, double stops, vibrato) on a separate
  test-only build. All ten steps passed in every run.

## 2. Screenshots

In `poc/screenshots/` (from the last acceptance run):

| File | Shows |
|---|---|
| `minuet-01-boot.png` | First paint in a fresh profile |
| `minuet-02-first-run-prefs.png` | The only first-run prompt (sheet reading preference) |
| `minuet-03-home.png` | Home, no account |
| `minuet-04-library.png` | Library with the curated piece |
| `minuet-05-reader-notation.png` | Notation rendered |
| `minuet-06-stage-ready.png` | Play-along stage before the take |
| `minuet-07-tune-check.png` | Tune check offered on the first take |
| `minuet-08-playing.png` | Mid-take: cursor, live grades |
| `minuet-09-report-top.png`, `minuet-10-report-full.png` | The on-device Performance Report |
| `minuet-11-after-reload-history.png` | After reload: the run in Progress → History |
| `minuet-12-after-reload-report.png`, `minuet-13-…-full.png` | After reload: the saved report with annotated sheet |

## 3. What was built

- **One switch, `WEB_ONLY`** (`src/web/webBuild.ts`). Both API request functions throw
  before reaching the network; server-sync hooks, analytics, sign-in, the Community tab,
  notifications and the tour are off. A same-origin CSP in `index.html` backs it up.
- **Curated library.** `tools/build_catalog.py` runs the existing Python MusicXML parser
  (copied verbatim, unmodified, into `tools/parser/`) once per piece and writes a static
  timeline + notation file. The app loads them as ordinary static assets. Nothing was
  ported to TypeScript.
- **On-device Performance Report** (`src/report/localReport.ts`). Built from the live
  take's own results and frame log, fed into the existing report components (summary,
  tiles, recommendations, heatmap, practice plan, annotated sheet). New: a "What this
  report measured" list that labels each measurement **Measured / Estimate / Not
  measured**.
- **Saved locally** through the existing history store (200 runs, newest 50 with full
  detail — the existing caps).

Report contents against your priority list:

| Asked for | Status in the PoC |
|---|---|
| Overall score | Yes |
| Intonation and rhythm scores | Yes |
| Annotated sheet music | Yes (existing component) |
| Performance heatmap | Yes (per measure) |
| Individual note deviations | Yes (cents and timing per note) |
| Sharp/flat tendency | Yes |
| Weakest measures | Yes (top 3, also drives the practice plan) |
| Double-stop feedback | Per-voice readings agree with the server within 5¢ (section 4); the score now counts both voices (B2, fixed — `SCORING.md`) |
| Vibrato measurements | Shown as **Estimate**: on the Minuet the rate is within 0.6 Hz of the server's and the width within 1¢; not reported when fewer than three held notes qualify |
| Deterministic practice recommendations | Yes (server rules ported, plus a weakest-measures line) |
| Locally saved results | Yes |
| Missing vs successful measurements distinguished | Yes — slides/scoops and wrong-octave notes are labelled "Not measured" |

## 4. Live grading vs server analysis

Full tables: `poc/findings/comparison.md` (generated by `poc/scripts/compare.mjs`).
Same recordings, graded by the browser's live engine and by the original server analysis.
Neither is treated as ground truth. Both were run at A = 442 Hz (the app's default); the
server's 440 default alone shifts every note by 7.9¢ and moves its pitch score on the
Minuet from 85.1 to 74.2.

### The curated piece (Minuet, 167 notes, 120 bpm)

| | Overall | Intonation | Rhythm | Mean timing | Tendency |
|---|---|---|---|---|---|
| Live, speakers (mic hears the app's click) | 84.4 | 80.2 | 88.6 | −62 ms | +8.0¢ |
| Live, headphones (mic hears only the violin) | 87.1 | 80.1 | 94.0 | −41 ms | +7.7¢ |
| Server, timing against the 120 click | 90.3 | 85.1 | 95.5 | −43 ms | +7.5¢ |
| Server, own fitted tempo (120.3) | 89.3 | 85.1 | 93.5 | — | +7.5¢ |

- **Overall:** the browser scores this take 3–6 points lower than the server.
- **Repeatability:** three identical speakers-mode runs gave 84.4, 85.2 and 86.8 overall.
  The live engine works in real time, so the same recording does not score identically
  twice; the server gives the same number every time.
- **Sharp/flat tendency agrees** (+7.7 to +8.0¢ live, +7.5¢ server), and both name
  measure 7 as the weakest bar. The other two weakest bars differ (14, 21 live; 39, 28
  server).
- **Intonation, note by note:** no systematic offset (mean difference under 1¢). The
  median difference is 6–7¢; 72% of notes are within ±10¢; the two engines give the same
  grade on 73–74% of notes. On 5–7 of 167 notes one says green and the other red.
  The largest: a C5 eighth note in measure 7 that live reads about +200¢ and the server
  +2.5¢. Every large disagreement is on a short note in this fast piece.
- **Timing, headphones:** the mean agrees within 2 ms (−41 vs −43). Note by note the
  agreement is looser (median difference 24 ms, correlation 0.47).
- **Timing, speakers:** when the app hears its own count-in clicks it measures its clock
  from them and shifts the result; here that moved every note about 20 ms earlier and
  cost 5 rhythm points. In the simulation the true offset is zero by construction, so
  this 20 ms is the size of the calibration uncertainty, not a fact about the playing.
- **Vibrato:** rate 4.8–4.9 Hz live vs 5.4 Hz server; width ±19–20¢ vs ±19.5¢; found on
  43–47% of held notes vs 44%.
- **Dynamic range:** 13 dB live vs 20 dB server. Shown as an estimate.
- **Slides:** the server counts 22 slides into notes; the browser does not measure them.

### How much a constant timing offset moves the score

The same recording, with the simulated player entering deliberately early or late
(speakers mode):

| Entry | Live rhythm | Live intonation | Live overall | Same grade as server |
|---|---|---|---|---|
| 40 ms early | 69.8 | 81.8 | 75.8 | 76% |
| On the click | 88.6 | 80.2 | 84.4 | 74% |
| 40 ms late | 97.2 | 77.7 | 86.9 | 66% |
| 80 ms late | 96.1 | 75.0 | 84.5 | 60% |

The table is lopsided — late scores higher than "on the click" — because of where the
test put the click, not because of the scoring. The recording has no metronome in it, so
beat one was placed on its first note, and the engine reads the rest of the take about
60 ms ahead of that. Around the take's own centre the same recording scores
92.5 / 96.7 / 93.5 at 40 ms early / centred / 40 ms late (`SCORING.md`, section 2).

Two things follow. First, 40 ms of uncorrected latency is worth up to 19 rhythm points
once a take is near the edge of the ±50 ms full-credit zone, so the calibration has to be
right on real devices (blocker B1). Second, intonation drifts
with timing too: the live engine decides which note a sound belongs to from the click
grid, so a late player's short notes get partly read from their neighbours. The server
aligns to the audio first and does not have this dependency.

### Exercise takes with a deliberate, known error

| Take | Intent | Live | Server |
|---|---|---|---|
| D major scale, in tune | No lean, small deviations | Pitch 92.8, lean +1.2¢, every heard note green | Pitch 92.3, lean +1.8¢, all green |
| D major scale, F♯ sharp | Both F♯s about 50¢ sharp | Both F♯s red (+42¢, +45¢) | Both F♯s red (+36¢, +36¢); also marks one G red (−39¢) that live reads −10¢ green |
| Twinkle, one wrong note | One note a whole step high | That note red (+230¢) | That note red (+233¢) |
| Twinkle, one octave slip | One note an octave out | Reads it in tune (labelled "not measured") | Flags the octave error |
| Open-string fifths | Both voices in tune | All 8 voices green, within 2¢ of the server | All green |
| Sixth with a sharp B | Upper B sharp | B red (+40¢, +40¢), D green; pitch score 65.8 (98.4 before the fix) | B red (+45¢, +40¢), pitch score 64.1 |
| Two long notes, vibrato | Ordinary vibrato | Vibrato not reported (needs three held notes) | 4.7 Hz, ±33¢ |

On these slow exercises the two engines agree on intonation almost note for note: 80–100%
of notes within ±5¢, the same grade on 88–100%. Every deliberate intonation error is
caught by both. The one real defect was the double-stop score (blocker B2): the browser
saw the sharp voice and graded it red, yet scored the note from the lower voice alone.
That is fixed: both voices now count, and the take scores 65.8 for pitch.

Rhythm on the exercise takes is not a fair test of either engine. They were recorded
freely, not against the app's click, so the simulated player is only lined up on the
first note. The two engines also disagree with each other there (by 45–150 ms on a
handful of long notes; the open-fifths take scores rhythm 37 live and 96.5 on the server
from four and two timed notes respectively).

### What the simulation can and cannot show

It shows the whole pipeline works in a browser and that live intonation is close to the
server's on slow material and looser on fast notes. It cannot show absolute timing on a
real device: the audio path is simulated, and an early version of the simulated player
read the browser's output latency before it had settled, which alone moved the rhythm
score from about 90 to 82. That was a test artefact and is corrected in these numbers,
but it is the clearest evidence of how sensitive the rhythm score is.

## 5. Remaining technical blockers

Ordered by how much they could change the plan.

| # | Blocker | Why it matters | Size |
|---|---|---|---|
| B1 | **Live timing is unverified on real devices.** | 40 ms of uncorrected latency moves the rhythm score by up to 19 points (section 4). The scoring itself was checked and is symmetric (`SCORING.md`); what is unproven is the clock on real hardware, and one measured weakness — a soft first note is timed late — waits on device recordings. The app already has the tools — latency calibration in "Set up your sound", and measuring its own count-in clicks — but nothing here proves they hold in desktop and mobile browsers; in the simulation the click measurement itself shifted results by 20 ms. | Needs you with an instrument: ~2–3 h across devices; fixes 4–6 h |
| B2 | ~~Double stops: grade and score disagree.~~ **Fixed.** | A double stop with one voice 40¢ sharp was graded red but scored 99. Every readable voice now counts in the score, the heatmap, the weakest bars and the advice; 29 tests (`SCORING.md`, section 1). | Done |
| B3 | **Fast notes: live intonation is looser, and depends on timing.** | On the Minuet's eighth notes live and server disagree green-vs-red on 5–7 of 167 notes (worst: C5 read about +200¢ live, +2.5¢ server), and agreement falls from 76% to 60% as the player gets later. On slow material agreement is near-total. | Investigate 3–5 h |
| B4 | **Removed features are disabled, not deleted.** | Community, classroom, accounts, lessons, analytics, sync and Firebase code is still in the bundle (about 110 source files import the API clients). They cannot reach the network, but they add weight and dead paths. Tests were not copied (372 test files in the original). | 16–24 h |
| B5 | **Dead ends still on screen.** | Library "Add" paths (MusicXML import, IMSLP, server search), downloads, the sampled Melody guide, a Settings "practice server" row, the "Set up your sound" banner, the welcome/tour (switched off, not rewritten), "Strings karaoke" copy. | 10–14 h |
| B6 | **Only Chromium was tested.** | Safari (desktop and iOS), Firefox and Android Chrome are untested. Known risk: the bundled pdf.js build needs a recent Safari. Microphone access needs HTTPS and a clear permission-denied state. | 8–12 h + your 1–2 h |
| B7 | **Catalog has one piece, provenance unconfirmed.** | The Minuet's source file was titled only "Music21 Fragment"; I identified it as BWV Anh. 116 from the notes. The composition is public domain; you need to confirm the transcription was not copied from a copyrighted edition. 10–20 pieces need sourcing with clear licences. | 8–12 h + your 2–3 h |
| B8 | **Not measured on device.** | Slides/scoops (the server found 22 on the Minuet) and wrong-octave notes (the server flags one in the octave-slip take; live reads it as in tune). Labelled honestly in the report; closing the gap is new engine work and is not proposed. | — |
| B9 | **No licence file.** | The original repo has no LICENSE. The new repo needs one, plus third-party notices. | Your decision; 1 h |
| B10 | **No backup of local data.** | With no account, clearing browser data loses history and PDFs. A simple export/import file would cover it; it is a small new feature, so it is your call. | 4–6 h if wanted |

Not blockers, noted for completeness: scales/arpeggios, bow-control, tuner, drone,
metronome, PDF reading/annotation/export and scanning were **not exercised** in this PoC.
The survey found them to be on-device features, but each needs a web check.

## 6. Recommended architecture for the separate repository

```
tentacle-web/
  src/                  React + Vite + TypeScript app, same folder-per-feature layout,
                        minus the removed sections
    web/                curated catalog loader
    report/             on-device Performance Report
  public/catalog/       generated timelines + notation (committed)
  tools/                build_catalog.py, vendored parser, pieces.json, source MusicXML
  tests/                unit tests ported for the kept sections
  e2e/                  the acceptance test (Playwright) + simulated microphone
  .github/workflows/    ci (typecheck, unit, build, e2e) and deploy (static host)
  LICENSE, THIRD_PARTY_NOTICES.md, PRIVACY.md, README.md
```

- **One static bundle, any static host.** No server, no environment secrets, no build-time
  keys. GitHub Pages or Cloudflare Pages both fit; HTTPS is required for the microphone.
- **Same stack, no new framework.** React 18, Vite, TypeScript, zustand, OSMD, pdf.js and
  the existing pitch worklet, exactly as today.
- **Delete rather than flag.** In the new repo the removed sections are deleted and the
  `WEB_ONLY` switch disappears with them. The network guarantee is kept by the CSP and by
  the acceptance test's "zero non-static requests" assertion running in CI.
- **Generated catalog is committed.** Day-to-day builds and deploys need only Node. Python
  is needed only when a piece is added; CI runs `build_catalog.py --check` so the
  committed files can never drift from their sources.
- **Capacitor shrinks to what the web uses.** The web build needs `@capacitor/core` and
  `filesystem`, both of which have web implementations that already work. `app`,
  `haptics` and `status-bar` reduce to small shims; camera, notifications, secure storage,
  app icon and social login are native-only and are not carried over, nor are the native
  projects.
- **Local data only**, in the existing localStorage / IndexedDB stores with the existing
  caps.
- **A public test recording.** CI needs an audio take that can live in a public repo. Your
  private recordings stay out; either one short take you release for the purpose, or a
  synthesised one.
- **Fresh history.** The new repo starts from a single initial commit with a note
  crediting its origin. The original repository is left untouched.

## 7. Revised workload estimate

"Automated" is implementation time by an agent working the way this PoC was built. "You"
is your own time and cannot be delegated.

| Work package | Automated | You |
|---|---|---|
| 1. New repo, licence, notices, CI, static deploy | 6–9 h | 2 h — create repo, pick licence and host, DNS |
| 2. Delete removed features, port tests for kept sections | 16–24 h | — |
| 3. Navigation, prompts, dead buttons, first-run, copy | 10–14 h | 1 h — review the walkthrough |
| 4. Curated library to 10–20 pieces | 8–12 h | 2–3 h — choose pieces, confirm licences |
| 5. Performance Report hardening (B3, tests; B2 is done) | 6–8 h | — |
| 6. Timing and calibration on the web (B1) | 4–6 h | 2–3 h — play takes on each device |
| 7. Web check of tuner, drone, metronome, scales, bow control | 6–10 h | 1 h |
| 8. PDF import / read / annotate / export on the web | 5–8 h | 0.5 h |
| 9. Camera scanning on the web | 4–6 h | 0.5 h |
| 10. Browser and mobile-layout QA (B6) | 8–12 h | 1–2 h |
| 11. Privacy page, permission and error states | 2–3 h | 0.5 h |
| **Total, full scope** | **75–112 h** | **10–14 h** |
| **Total with the cuts in section 8** | **about 58–88 h** | **about 9–13 h** |

Separate from the release: the credential exposure (section 9), about 1–2 h of your and
your collaborator's time.

The ranges are wide where nothing was exercised yet (packages 7–10). The PoC removed the
largest unknown — whether live grading plus a local report can stand in for the server —
but it tested one piece, one browser engine and a simulated microphone.

## 8. Features to remove to reduce workload

Beyond the removals you already listed:

| Remove or defer | Saves | Cost to the product |
|---|---|---|
| **Camera scanning** | 4–6 h and the riskiest web surface | You asked for it only "if reliable"; PDF import still covers bringing in sheet music |
| **Sampled Melody guide** (server-hosted samples) | 2–4 h and hosting weight | Use the existing synth voice |
| **App tour** — replace with nothing or one intro card | 3–4 h | The app is simpler without the removed sections |
| **Studio presence and leaderboards** (keep the local practice clock) | 3–5 h | They need other people, so they are gone with accounts anyway |
| **Glimmer economy and Hatchery**, only if they prove tied to accounts | 4–6 h | Skins and appearance settings stay |
| **PDF export** if it proves flaky on the web | 2–3 h | Reading and annotating stay |
| **New strings in English only** (keep the eight existing locales as they are) | 3–5 h | New web-only text falls back to English |
| **Data export/import** (B10) — do not build | 4–6 h | No backup of local progress |
| **PWA install and offline start** — defer, as you suggested | 6–10 h | Needs a connection to load |

Not recommended to cut: the coverage list in the report (it is what keeps the report
honest), and double-stop and vibrato readings (already built; B2 is fixed, they only
need clear labelling).

## 9. Credential exposure — separate track

Checked read-only; nothing was changed.

- The original repository on GitHub is **public**.
- `apps/server/_community/community.db` was untracked in June, but it is **still in the
  history**: four commits reachable from `main`, and present on 24 remote branches. Per
  the June audit it holds four accounts' password hashes and salts, session-token digests
  and the social graph.
- Hashes in a public history should be treated as exposed, whatever their strength.

Recommended, in order:

1. **Now:** on the hosted server, change or delete those four accounts and clear all
   sessions. If any of those passwords is used elsewhere, change it there too. This is the
   step that actually removes the risk, and it needs your collaborator's access.
2. **Decide:** purge the file from history (rewrites every branch and breaks open PRs and
   forks; GitHub may also need to be asked to drop cached copies), or make the repository
   private. Since the web release gets its own clean repository, making the original
   private is the cheaper option.
3. The new repository starts with no history, and the PoC copied no databases, env files
   or recordings into tracked paths. `apps/app/.env.production` (public Firebase web keys
   and Google client IDs) was deliberately not copied.

I did not rotate, purge or change visibility — those are yours to authorise.

## 10. Proposed implementation sequence

1. **Decisions from you** (section 11) and the credential step 1 above.
2. **Device check of timing (B1)** before anything else is built on it: you play the
   Minuet on your phone and laptop in the PoC build served over HTTPS on your network.
   If rhythm is not trustworthy on the web, the report's rhythm half needs rethinking and
   it is better to know first.
3. **Create the clean repository** from this folder (single commit, licence, CI running
   the acceptance test).
4. **Delete removed features**, port the tests for what stays, get CI green.
5. **Fix the report** (B3; B2 is done) and add the rest of its unit tests.
6. **Clean the surface**: navigation, prompts, dead buttons, first run, privacy page.
7. **Web-check the kept tools**: tuner, drone, metronome, scales, bow control, PDF.
8. **Grow the catalog** to 10–20 pieces.
9. **Browser and mobile QA**; fix.
10. **Deploy** to the static host — only on your explicit go-ahead.

Stopping here, as instructed: no migration and no deployment have been started.

## 11. Decisions needed from you

1. Go ahead with the full release on this plan, and with which cuts from section 8?
2. Licence for the new repository.
3. Host and domain for the static site.
4. Confirm the Minuet transcription's provenance, and name the pieces you want (or let me
   propose 15 public-domain candidates with licences for you to approve).
5. Credential exposure: who clears the four accounts, and purge history or go private?
6. May one short take of yours be published as the public test recording, or should the
   test use a synthesised one?
