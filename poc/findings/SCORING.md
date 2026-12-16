# Scoring investigation — double stops and rhythm timing

16 December 2026. Two scoring questions were raised against `REPORT.md` before release.
This is what was found, what was changed, and what was deliberately left alone.

All work is inside this folder, left as uncommitted changes in the working tree: nothing
was committed, pushed or deployed. The original Tentacle repository was read, never
modified. The app is still entirely client-side.

## The short version

| | Double stops | Rhythm timing |
|---|---|---|
| The report | A sixth with the upper note 40¢ sharp was coloured red and scored 98.4 | The Minuet scored 69.8 played 40 ms early, 88.6 "on the click", 97.2 played 40 ms late |
| Cause | A real defect: a double stop kept its weakest voice's colour but was scored on its lower voice's cents | Not a scoring defect: the recording contains no metronome, and the benchmark put the click 60–80 ms ahead of where the take actually sits |
| Change | Fixed. Every readable voice now counts in the pitch score, completeness, the heatmap, the weakest bars, the weakest-notes line and the advice | No change to the rhythm algorithm, its constants or its thresholds. The benchmark now also tests around the take's own centre |
| Same benchmark after | Pitch 65.8 (the server gives 64.1) | 40 ms either side of the take's own centre: 92.5 / 96.7 / 93.5 |
| Tests | 29 new, 16 of which fail on the old rule | 23 new, holding the symmetry and the validated scores of eight real takes |

One real weakness in rhythm was measured and **not** changed, because the evidence for
the fix is not yet strong enough: a note that enters softly after silence is timed late
(section 2.6).

Full numbers for everything below: `poc/findings/scoring/tables.md`.

---

## 1. Double stops

### 1.1 What was wrong

During a take the app reads each voice of a double stop separately
(`src/live/chordReader.ts`) and grades each one: the lower voice on how far the pair sits
from concert pitch, the upper voice on how pure the interval is. That part was right, and
it agreed with the server to within 5¢.

The fault was in what happened next. The note was given the colour of its weakest voice
and the cents of its *first* voice, and every number downstream used only that one cents
value:

| Output | What it used | Effect of an upper voice 40¢ sharp |
|---|---|---|
| Note colour | weakest voice | red — correct |
| Pitch score, overall score (`liveParts`) | lower voice's cents | none |
| Heatmap cell (`heatmap.ts`) | lower voice's cents | none: the bar stayed green |
| Weakest bars, practice plan (`localReport.ts`) | lower voice's cents | none: the bar was never listed |
| Weakest-notes line | lower voice's cents | listed as "D4+B4 (0¢)" |
| Advice | weakest bars | "Clean, even take" beside a red note |
| A voice that never sounded | — | coloured "missing", cost nothing |

Moving the upper voice from 0 to 40 to 80¢ left the pitch score, the bar credit, the weak
bars and the advice identical. The original app hid this because the server's report
replaced the live number; Tentacle Web has no server, so the live number is the score.

### 1.2 The fix

One rule, applied everywhere a number is made from intonation. It lives in
`src/scoring/pitchUnits.ts` (for the report) and `livePitchUnits` in
`src/live/liveScoring.ts` (for the take).

**Intonation is counted in pitch units.** A single note is one unit. A double stop is one
unit per voice the analysis can read. A voice is one of three things:

| | Meaning | Counts as |
|---|---|---|
| Measured | found, with a cents reading | a unit, with credit |
| Missing | it could have been read and was not there | a unit, with no credit — it lowers completeness, exactly as a missed single note does |
| Unmeasurable | its pitch sits on a harmonic of the lower voice (unison, octave, twelfth), so no microphone can separate it | not a unit: nothing was learned, so nothing is credited or charged |

Then, with *M* the measured units and *U* the measured plus the missing ones:

- pitch score = the mean credit over *M*
- completeness = |*M*| ÷ |*U*|
- overall = completeness × (½ pitch + ½ rhythm) — unchanged

Each voice's credit uses exactly the reading its colour used: the lower voice its drift
from concert pitch (with the note's expressive allowance), an upper voice its interval
error, strictly. The tuning model, the bands and the expressive tolerances are untouched.

The bar credit behind the heatmap and the weakest-bars list is now one shared function
averaged over the same units, so the two cannot disagree. The weakest-notes line shows
the cents of the voice that is actually out. Rhythm still counts a double stop as one
event in time.

### 1.3 Why this way of combining the voices

Four options were considered.

| Option | Upper voice +40¢ on 3 of 6 notes scores | Problem |
|---|---|---|
| Lower voice only (before) | 100 | The upper voice has no weight at all |
| Weakest voice per note | 66.7 | Improving the better voice changes nothing — the same defect, mirrored. It also repeats what the colour already says |
| Mean of the voices, one share per note | 83.3 | A finger in a double stop counts half as much as the same finger on a single note; a missing voice needs fractional completeness |
| **Mean over every measured pitch (chosen)** | 77.8 | — |

Reasons for the last:

1. **It is the same estimator single notes already use** — the average closeness of the
   pitches you stopped. A stopped pitch has the same weight whether it sounds alone or
   with another. For a piece with no double stops it reduces exactly to the old formula
   (tested against the old formula on random takes).
2. **Every measured voice has a positive weight**, so the score moves whenever either
   voice moves, and by the same amount sharp or flat.
3. **It marks a double stop on the two things that make it in tune** — where the pair
   sits, and how pure the interval is — as two separate readings. So interval accuracy
   does contribute separately; it did not need a new term, only its weight restored.
4. **Missing and unmeasurable fall out naturally**: a missing voice is a unit without
   credit, an unmeasurable one is not a unit.
5. **It is the server's rule with two holes closed.** The server also counts one unit per
   detected pitch. But it counts an unmeasurable octave voice as a perfect 0¢ reading
   (free credit), and it never charges for a voice that did not sound.

### 1.4 Before and after

A six-bar probe run through the app's own code (`poc/scoring/doublestops.ts`): two single
notes in tune, then a sixth, a third, a fifth, and an octave.

| Case | Pitch | Completeness | Overall | Bar credit, bars 3–6 | Weak bars listed |
|---|---|---|---|---|---|
| All in tune | 100 → 100 | 1 → 1 | 100 → 100 | 100 100 100 100 → same | none → none |
| Upper voice ±20¢ | 100 → 88.9 | 1 → 1 | 100 → 94.5 | 100 100 100 100 → 83 83 83 100 | none → 3, 4, 5 |
| Upper voice ±40¢ | 100 → 77.8 | 1 → 1 | 100 → 88.9 | 100 100 100 100 → 67 67 67 100 | none → 3, 4, 5 |
| Upper voice ±80¢ | 100 → 66.7 | 1 → 1 | 100 → 83.4 | 100 100 100 100 → 50 50 50 100 | none → 3, 4, 5 |
| Lower voice ±40¢, interval pure | 55.6 → 70.4 | 1 → 1 | 77.8 → 85.2 | 33 33 33 33 → 67 67 67 33 | 3, 4, 5 → 6, 3, 4 |
| Lower +40¢ and interval +40¢ | 55.6 → 48.1 | 1 → 1 | 77.8 → 74.1 | 33 33 33 33 → same | 3, 4, 5 → same |
| Upper voice never sounds | 100 → 100 | 1 → 0.667 | 100 → 66.7 | 100 100 100 100 → 50 50 50 100 | none → 3, 4, 5 |
| Lower voice never sounds | 100 → 100 | 1 → 0.667 | 100 → 66.7 | 100 100 100 100 → 50 50 50 100 | none → 3, 4, 5 |
| Octave, upper voice unreadable | 100 → 100 | 1 → 1 | 100 → 100 | unchanged | none → none |
| One bar only, upper +40¢ | 100 → 92.6 | 1 → 1 | 100 → 96.3 | 100 … → 67 100 100 100 | none → 3 |

Two rows deserve a comment. With only the lower voice out, the score *rose* (55.6 →
70.4): before, the pure interval earned nothing, so the lower voice's drift was the whole
mark. And the octave's bar (bar 6) is now the weakest in that case, correctly: its one
readable voice is the one that is out.

The weakest-notes line for "upper voice +40¢" read `D4+B4 red 0¢` before and
`D4+B4 red 40¢` after. The advice read "Clean, even take" before and "Measures 3, 4, 5
were your least in-tune bars" after.

On the real recordings, in the browser:

| Take | Live before | Live after | Server |
|---|---|---|---|
| Sixth with a sharp B (`val_ds_detune`) | pitch 98.4, overall 99.2, weak bars none, "D4+B4 red (−1¢)" | pitch 65.8, overall 82.9, weak bars 2, 1, "D4+B4 red (+40¢), D4+B4 red (+40¢)" | pitch 64.1 |
| Open-string fifths (`val_ds_open`) | pitch 99 | pitch 98.1 | all green |

The remaining gap to the server on the sharp sixth is the reading itself (live +40¢ and
+40¢ on the B; server +45¢ and +40¢), not the arithmetic.

### 1.5 The questions asked, answered

- **Do both voices contribute appropriately?** They do now. Before, the upper voice
  contributed to the colour only.
- **Does the lower voice decide the result disproportionately?** Before, it decided the
  number entirely. Now each voice is one unit. One asymmetry remains and is part of the
  existing tuning model, not of the aggregation: the interval is measured *from the lower
  voice as it sounded*, so a lower voice that is out shows up in both readings (as drift
  and as an impure interval), while an upper voice that is out shows up in one. A lower
  voice 40¢ sharp under a correctly placed upper note costs more than the reverse. This
  is how the server grades too. It was left as it is; changing it would be a change to
  the tuning model.
- **Missing, uncertain or wrongly detected voices?** Missing: charged through
  completeness. Unmeasurable (octave, unison, twelfth): left out, and reported as
  "assumed" in the note list as before. A double stop the reader could not resolve at
  all falls back to its single reading, as before.
- **Are grades, scores, heatmap, weakest bars and advice consistent?** Yes, and tests
  hold them together: a red double stop lowers its bar, the bar is listed, the advice
  names it, the weakest-notes line shows the bad voice's cents, and the heatmap and the
  weakest-bars list give a bar the same credit.
- **Should interval accuracy contribute separately?** It already is a separate reading —
  the upper voice's unit *is* the interval's purity. No further term was added.

### 1.6 What did not change

- Single-note scoring: identical, and tested against the previous formula.
- Note colours, bands, the just-intonation model, the looser band for drift, the
  expressive allowances.
- The bar-credit formula (100 at 0¢, 0 at 60¢); only what it averages over.

The grader version went from 2 to 3 (`GRADER_VERSION` in `src/scoring/grade.ts`), so
saved runs are stamped with the rule that scored them.

### 1.7 Limits

- **Evidence on real instruments is thin**: two recordings, six double stops in all. The
  probe and the tests cover the arithmetic; they cannot show how reliably a phone or
  laptop microphone separates two voices in a live room.
- **A voice more than about 120¢ out reads as missing**, not as a wrong note (the reader
  only looks near the expected pitch). It is charged either way, through completeness
  rather than pitch.
- **Colour and bar credit use different scales, as they always have.** A note is green
  within 15¢ (30¢ for the lower voice's drift); a bar is called weak below 85, which is
  an average of 9¢. So a bar of green notes can still be listed as weak. This is true of
  single notes too and was not changed.
- **An octave is marked on one voice.** The upper note of an octave, unison or twelfth
  cannot be measured, so nothing is said about it.

---

## 2. Rhythm timing

### 2.1 The question

On the Minuet benchmark the same recording scored higher when the simulated player came
in 40 ms *late* than "on the click", and much lower 40 ms early. The engine also reported
a median timing error of about −65 ms for the unshifted take. Is the scoring lopsided?

### 2.2 The answer

No. The scoring is symmetric. The benchmark's zero was in the wrong place.

- The recording has **no metronome in it** (checked: no periodic clicks in any band; the
  lead-in holds only handling noise). So nothing in the audio says where the beat was.
- The benchmark had to put the click somewhere. It put beat one on the take's **first
  note**, using the server's estimate of when that note began.
- Read by the engine, the rest of the take then sits about 60–80 ms ahead of that click.
  Moving the player 40 ms later brings most notes into the ±50 ms full-credit zone;
  moving 40 ms earlier pushes them down the slope. That is the whole effect.

Measured around the take's own centre instead, the same recording gives:

| Offset from the take's own centre | −80 | −60 | −40 | −20 | 0 | +20 | +40 | +60 |
|---|---|---|---|---|---|---|---|---|
| Rhythm (offline, real Minuet) | 81.6 | 89.4 | 94.4 | 96.6 | 97.2 | 96.0 | 93.7 | 88.9 |

The freely recorded D major scale shows the anchor is arbitrary rather than a lean in the
engine: there the first-note anchor sat 80 ms on the *other* side of the take's centre,
and "late" scored worse.

### 2.3 How this was established

Ground truth was built three independent ways, none of which assumes the Minuet
recording is on time.

**(a) Synthetic takes with exactly known onsets.** `poc/scoring/lib/synth.ts` builds a
take note by note, so each note's start is known to the sample. Eight articulations
(abrupt and soft legato, a resonant room, quick and slow detached attacks, loud, soft,
vibrato with noise), three pieces (Minuet at 120 bpm, a scale at 60, Twinkle at 80), two
sample rates, every offset from −150 to +150 ms in 10 ms steps, run through the app's own
detector, matcher and credit curve.

- The curve keeps its shape and its symmetry: around its own centre a typical take gives
  85 / 100 / 100 / 100 / 85 at −80 / −40 / 0 / +40 / +80, which is what the credit curve
  says a take that far off deserves.
- The centre is not at zero. Clean synthetic tones are read 15–55 ms early, by an amount
  that depends on the articulation (−54 ms abrupt legato, −28 ms soft legato, −50 ms
  quick detached, −24 ms slow detached). A long reverberant tail moves it the other way.
- Tempo and note length make no difference: from 40 to 160 bpm and 250 to 1500 ms notes
  the offset stays at −26 ms (soft legato) and −47 ms (quick detached).
- 44.1 kHz and 48 kHz agree to within 9 ms per cue.

**(b) Phone frame logs with the count-in clicks as the clock.** Eight real violin takes
from the original app's evaluation set. The app heard its own clicks in each, so the true
clock is known. All eight reproduce the scores they were validated at (on time 94.5,
staccato 100 and 100, repeated notes 70.8, rests 78.7, late 14.2, rushing 10.9, pianissimo
withheld). The two staccato takes, swept early and late, give 85.0 / 99.6 / 100 / 98.9 /
84.9 — symmetric, and what is deserved.

**(c) An independent onset reference on the real recordings.**
`poc/scoring/lib/reference.ts` shares nothing with the app's rhythm chain: no 85 ms
window, no pitch detector, no fixed thresholds, no fitted constants. It follows each
note's own partials at 2 ms steps and marks where their energy is halfway up. Against
exact synthetic truth it is accurate to 0.2–2 ms scatter and is unaffected by loudness.

On the Minuet it says the player held **120.01 bpm** against a printed 120, with no drift
across the take and ±28 ms of ordinary note-to-note scatter. The recording is steady.
What it cannot say — what nothing can — is where a click would have been.

### 2.4 Where each suspect stands

| Suspect | Finding |
|---|---|
| The recording itself | Steady (120.01 bpm, ±28 ms scatter). It has no metronome in it, so its position against a click is unknowable. |
| Simulated microphone alignment | **The cause.** Beat one was placed on the first note. The engine times that note with one cue (sound after silence) and almost every other note with two others (pitch change, bow change), and on this recording those read 60–90 ms earlier than the first-note cue. |
| Pipeline latency | Accounted for. The analysis delay is computed from the real sample rate (85 ms at 48 kHz, 93 ms at 44.1 kHz). The simulated microphone path added about 20 ms, which the app measured from its own clicks and removed. |
| Click leakage | No effect found. Speakers and headphones runs differ by a constant −18 ms note by note (the clock correction just described), with 3 of 160 notes differing by more than 30 ms. No sign of clicks being taken for notes. |
| Onset detection | Symmetric in shape. Its zero point is a calibration, not a measurement — see 2.5. One real weakness on soft entries — see 2.6. |
| Latency compensation | Works when the microphone hears the count-in (speakers). With headphones the app cannot hear its clicks and falls back on its constants; an uncalibrated input delay then reads straight through as lateness. This needs real devices (2.8). |
| The credit curve | Exactly symmetric: full credit inside ±50 ms, none by ±250 ms. |

### 2.5 What "on the click" means to the engine

The engine has three ways of noticing a note start, and each fires a different distance
from the true start. It removes a fixed delay for each: −70 ms (sound after silence),
+45 ms (pitch change), −25 ms (bow change on a repeated note). These are not arbitrary:
two of them can be predicted from the geometry of the analysis window, and the
predictions land within a few milliseconds of the fitted values (the count-in click
should read −43 ms and reads −39; an abrupt attack should read about −67 to −75 and reads
−70).

But they were fitted on one violinist, one phone and one room, from three takes per cue,
*assuming the player was exactly on the click*. So the engine's zero means "where this
player's on-the-click notes sit". For clean synthetic tones that is 15–55 ms away from
the physical start of the note; against the independent reference on real violin it is
40–100 ms before the note's energy is halfway up. Neither is an error in the scoring.
Both say the absolute zero is known to a few tens of milliseconds, not to a few.

In practice the ±50 ms full-credit zone absorbs most of this. It matters for a player
who is consistently near the edge of that zone.

No correction was applied. There is no independent evidence for what the "right" offset
would be, and shifting the constants to make one benchmark symmetric would only move the
error onto other recordings — the D major scale, for one, would get worse.

### 2.6 The soft-entry weakness (found, measured, not changed)

"Sound after silence" is detected when the level crosses a fixed loudness. A loud note
crosses it at the foot of its rise; a soft one crosses it near the top, later.

The evidence is in the click-referenced phone takes themselves:

- In the "on time" legato take the first note reads **103 ms late**, though the frames
  show its sound beginning on the beat and swelling slowly. In "repeated" it reads
  **317 ms late**.
- Across the legato takes, notes timed by this cue read 50–90 ms later than their
  pitch-change neighbours.
- Within one staccato take, the quieter a note, the later it reads (correlation −0.74
  over 15 notes; −0.15 in the second take).

It affects the first note of a take and notes after rests — one note in fifteen on a
scale, far fewer in a piece.

A variant was built and measured that keeps detection as it is and times a soft note
where its level first reached 35% of what it settles at (35% being where the fixed
threshold sat on the takes the −70 ms was fitted on):

| Take | Rhythm now | With the variant | First-note reading now → variant |
|---|---|---|---|
| on time | 94.5 | 96.2 | +103 → +44 ms |
| repeated | 70.8 | 75.1 | +317 → +146 ms |
| rests | 78.7 | 78.3 | notes after rests +16 → −2 ms |
| staccato / staccato 2 | 100 / 100 | 100 / 100 | scatter 17.3 → 12.0 ms and 12.6 → 9.7 ms; centre moves 4–6 ms earlier |
| late, rushing | 14.2, 10.9 | 14.2, 10.9 | — |

It helps, but it was **not adopted**:

- It roughly halves the error rather than removing it.
- It moves the calibrated centre of the staccato takes by 4–6 ms.
- It makes one take's scatter worse (four notes after rests: 8 → 15 ms).
- It can walk back onto the metronome's own bleed when a soft note follows a click
  closely. On a laptop, where the speaker sits next to the microphone, that risk is
  unmeasured.

The variant is kept outside the app in `poc/scoring/lib/attackLevel.ts`, and
`timing.ts bundles --variant attack-level` reproduces the table. Deciding it needs a few
click-referenced recordings with soft entries on the real target devices (2.8).

### 2.7 What was changed

- **The benchmark.** `poc/scripts/run-all.sh` now also runs the Minuet around the take's
  own centre (it reads the first run's median timing and shifts the player by that much,
  then enters 40 ms early and late of there). This tests the shape of the scoring
  honestly. It does not, and cannot, prove where the centre should be.
- **Tests.** The credit curve is the same early as late at every distance; the matcher
  recovers early and late offsets alike for each cue across seven tempo and note-length
  combinations; the rhythm score is equal either side of the click; synthetic takes
  through the whole chain score alike 40, 80 and 120 ms either side of the engine's
  centre; the eight phone takes keep their validated scores.
- **Nothing in the rhythm algorithm**: no offset, no constant, no threshold.

In the browser, the Minuet benchmark before and after:

| Player | Rhythm before (first-note anchor) | | Player | Rhythm now (take's own centre) |
|---|---|---|---|---|
| 40 ms early | 69.8 | | 40 ms early | 92.5 |
| "on the click" | 88.6 | | on the centre | 96.7 |
| 40 ms late | 97.2 | | 40 ms late | 93.5 |

The first-note anchor read a median of -58 ms on this run, so the centred runs moved the player 58 ms later and then 40 ms either side of that. Their own median readings came out at -44, -5 and +40 ms. A real-time browser run does not repeat exactly (three identical runs before this work gave 84.4, 85.2 and 86.8 overall), so read these to a point or two.

### 2.8 Remaining limits, and the device tests that would settle them

1. **Absolute timing on real devices is still unproven.** Everything here is offline or
   simulated. Per target browser (Chrome on a laptop, Safari on iPad and iPhone, Chrome
   on Android), with the device's own speakers: play a scale at 80 bpm on the click,
   legato and then staccato, and save the take's rhythm data (the link on the result
   screen). `node poc/scoring/run.mjs timing.ts bundles --dir <folder>` then reports what
   matters: the clicks were heard, the clock correction is within about ±20 ms, the median
   reading is within about ±20 ms, and rhythm is 90 or more.
2. **Headphones.** Repeat with wired and with Bluetooth headphones. The app cannot hear
   its clicks, so any uncalibrated input delay shows up as lateness. If the median is
   more than about 30 ms out, headphone users need the in-app latency calibration before
   rhythm is scored.
3. **Soft entries** (2.6). One legato take that begins pianissimo, on each device. The
   first note's reading against its neighbours decides whether the variant is worth
   adopting.
4. **Click bleed on a laptop.** In the saved rhythm data, check the level during the
   count-in. If the click alone exceeds 0.008 the app may take clicks for notes.
5. **Fast notes.** An offset larger than half the gap between notes cannot be told from
   the neighbouring note arriving the other way. At 120 bpm in eighths that limit is
   125 ms; below about 190 ms per note the detector's 85 ms window cannot keep up.
6. **Repeated notes** score about 71 on a real on-time take. The bow-change cue is the
   least reliable of the three. Not investigated further here.

---

## 3. Validation

Run on the final build, 16 December 2026:

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run build` (production) | clean |
| `npm test` | 52 of 52 pass (4 files) |
| New double-stop tests against the old rule | 16 of 29 fail, as they should; all pass with the fix |
| `tools/build_catalog.py --check` | clean (167 notes, 40 measures) |
| Ten-step acceptance test, Minuet, fresh browser profile, network blocked | all ten pass |
| All 15 browser benchmark runs (`poc/scripts/run-all.sh`) | all ten criteria pass in every run |
| Phone frame logs, eight takes | all eight reproduce their validated rhythm scores |
| `src/live/onsets.ts` against the original app's copy | identical |
| Original Tentacle repository | unmodified (`git status` unchanged) |

Browser benchmarks before and after (full table in `scoring/tables.md`):

| Run | Overall | Intonation | Rhythm |
|---|---|---|---|
| Sixth with a sharp B | 99.2 → 82.9 | 98.4 → 65.8 | 100 → 100 |
| Open-string fifths | 68.0 → 67.3 | 99.0 → 98.1 | 37.0 → 36.5 |
| Minuet, speakers | 84.4 → 85.0 | 80.2 → 80.0 | 88.6 → 90.0 |
| Minuet, headphones | 87.1 → 86.6 | 80.1 → 80.0 | 94.0 → 93.1 |
| Minuet, 40 ms early of the first-note anchor | 75.8 → 77.6 | 81.8 → 82.1 | 69.8 → 73.0 |
| Minuet, 40 ms late of the first-note anchor | 86.9 → 86.2 | 77.7 → 78.3 | 97.2 → 96.2 |
| D major scale, in tune | 80.0 → 80.1 | 92.8 → 92.8 | 67.2 → 67.4 |
| D major scale, F♯ sharp | 88.5 → 87.9 | 79.4 → 79.2 | 97.5 → 96.6 |
| Twinkle, one wrong note | 81.9 → 86.5 | 84.3 → 84.2 | 79.4 → 88.7 |

Only the two double-stop takes changed because of the fix. The open fifths moved by 0.9
because all eight voices are now averaged rather than the four lower ones. Every other
difference is run-to-run variation: the take is played in real time, and the rhythm code
is unchanged (three identical Minuet runs before this work gave 84.4, 85.2 and 86.8). The
Twinkle rhythm figure rests on 11 timed notes, which is why it moves most.

## 4. Files

Changed in the app:

| File | Change |
|---|---|
| `src/live/liveScoring.ts` (new) | The live grader's pure scoring rules, moved out of `useLiveScore.ts` so they can be tested without a browser: `liveParts`, `liveOverall`, `gradeChordVoices`, and the new `livePitchUnits` |
| `src/live/useLiveScore.ts` | Re-exports the above; the double-stop grading step now calls `gradeChordVoices` |
| `src/scoring/pitchUnits.ts` (new) | Pitch units for a report: units per note, bar credit, weakest voice |
| `src/scoring/heatmap.ts` | Bar credit averaged over pitch units |
| `src/report/localReport.ts` | Weakest bars, weakest notes and "heard" counted in pitch units; an upper voice's reported pitch is where it actually sounded |
| `src/scoring/grade.ts` | `GRADER_VERSION` 2 → 3 |

Tests: `src/live/doubleStops.test.ts`, `src/scoring/pitchUnits.test.ts`,
`src/live/rhythmSymmetry.test.ts`, `poc/scoring/rhythm.test.ts`.

Experiments (`poc/scoring/`): `doublestops.ts`, `timing.ts`, `reference.ts`,
`transitions.ts`, `tables.mjs`, and `lib/` (`synth.ts`, `reference.ts`, `chain.ts`,
`pipeline.ts`, `attackLevel.ts`). Results: `poc/findings/scoring/`. The benchmark runs
from before this work are kept in `poc/findings/runs-before/`.

`src/live/onsets.ts` — the rhythm detector, matcher and constants — is byte-for-byte
unchanged.
