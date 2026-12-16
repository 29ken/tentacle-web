# Tentacle Web — proof of concept

A browser-only build of Tentacle: no account, no backend, no database, no paid API.
This folder is a **local proof of concept**, not yet the clean release repository. It is
not a git repository, nothing here has been pushed or published, and the original
`tentacles-app` repository was only read, never changed.

Start with **[`poc/findings/REPORT.md`](poc/findings/REPORT.md)** — the pass/fail table,
blockers, architecture, estimates and the proposed sequence.

## What is here

| Path | What it is |
|---|---|
| `src/`, `public/`, `index.html`, `vite.config.ts` | The app, copied from `tentacles-app/apps/app` (no tests, no native projects, no env files, no git history) and cut down to web-only. |
| `src/web/webBuild.ts` | The one switch, `WEB_ONLY`. Every server call throws before it reaches the network. |
| `src/web/curated.ts`, `src/catalog/index.json`, `public/catalog/` | The curated library: static note timelines + notation, generated at build time. |
| `src/report/localReport.ts`, `src/report/MeasurementCoverage.tsx` | The on-device Performance Report ("Option A"). |
| `tools/build_catalog.py`, `tools/parser/`, `tools/catalog/` | Build-time catalog generator. `tools/parser/tentacle_parser/` is the existing Python MusicXML parser, copied verbatim; it never runs in the browser. |
| `poc/scripts/` | The acceptance test, the simulated microphone, the server-reference grader and the comparison. |
| `poc/findings/` | Results: report, comparison, per-run JSON (`runs/`), server gradings (`server/`). |
| `poc/screenshots/` | Screenshots of the working flow from the last acceptance run. |
| `poc/audio/` | Local recordings used as the simulated microphone. **Git-ignored on purpose** — private recordings must not go into a public repo. |
| `poc/fixtures/` | Test-only exercise sheets and the take↔sheet pairings used by the comparison. |

## Run it

```sh
npm install
npm run dev            # http://localhost:5173 — the app, no server needed
npm run build          # production bundle -> dist/ (static files only)
npm run preview        # serve dist/ locally
npm run typecheck
```

`dist/` is the whole product: any static host can serve it.

## Rebuild the curated library

```sh
python3.11 -m venv tools/.venv && tools/.venv/bin/pip install -r tools/requirements.txt   # once
tools/.venv/bin/python tools/build_catalog.py            # writes public/catalog/ + src/catalog/index.json
tools/.venv/bin/python tools/build_catalog.py --check    # parse everything, write nothing
```

To add a piece: put its MusicXML in `tools/catalog/sources/`, add an entry (with its
licence and provenance) to `tools/catalog/pieces.json`, run the command above, rebuild.

## Run the acceptance test

Needs `poc/audio/minuet.wav` (48 kHz mono 16-bit; see "Recordings" below).

```sh
npm run build
node poc/scripts/acceptance.mjs            # ten steps, fresh browser profile, network blocked
```

It opens the built app in a brand-new headless Chromium profile, blocks every request
that is not to the app's own static files, plays a real violin recording into a simulated
microphone in time with the app's count-in, and checks each of the ten steps. Exit code 0
means all ten passed. It writes `poc/findings/runs/minuet.json` and the screenshots.

Everything the findings are built from can be re-created with:

```sh
sh poc/scripts/build-fixtures.sh           # test-only bundle with the exercise sheets
sh poc/scripts/run-all.sh                  # ~20 min: every browser run, then the comparison
```

The server-side reference gradings in `poc/findings/server/` were produced by
`poc/scripts/server_reference.py`, which imports the original server's analysis code
read-only (`TENTACLE_SERVER_DIR=<tentacles-app>/apps/server`, run with that server's
virtualenv). It is only needed to regenerate those files.

## Run the unit tests and the scoring experiments

```sh
npm test                                   # 75 tests, a few seconds
```

The tests cover the two scoring questions looked at before release
(`poc/findings/SCORING.md`): double stops are scored on both voices, and rhythm is scored
the same early as late. The phone frame-log tests skip themselves when
`poc/scoring/bundles/` is absent.

The experiments behind that document run the app's own scoring code offline (no browser):

```sh
node poc/scoring/run.mjs doublestops.ts            # double-stop probe, every output the player sees
node poc/scoring/run.mjs timing.ts synth           # exact-onset synthetic takes, −150…+150 ms (about 5 min)
node poc/scoring/run.mjs timing.ts tempo           # the same across tempos and note lengths
node poc/scoring/run.mjs timing.ts real            # real violin recordings (needs poc/audio/)
node poc/scoring/run.mjs timing.ts bundles         # phone frame logs with count-in clicks
node poc/scoring/run.mjs reference.ts validate     # how accurate the independent onset reference is
node poc/scoring/run.mjs reference.ts real         # player's timing vs the engine's, on real takes
node poc/scoring/tables.mjs                        # -> poc/findings/scoring/tables.md
```

`poc/scoring/bundles/*.json` are the eight rhythm frame logs from the original app's
`apps/app/eval/rhythm/bundles/` (numbers only, no audio); copy them in to run that part.

### Recordings

The recordings are not in this folder's tracked content. To recreate `poc/audio/`:

```sh
SRC=<tentacles-app>/apps/server
ffmpeg -i $SRC/samples/minuet.wav -ac 1 -ar 48000 -c:a pcm_s16le poc/audio/minuet.wav
for t in val_int_clean val_int_sharp3 val_notes_wrong val_notes_octaveslip val_ds_open val_ds_detune val_vib_normal; do
  ffmpeg -i $SRC/recording_protocol/real/$t.m4a -ac 1 -ar 48000 -c:a pcm_s16le poc/audio/$t.wav
done
```

## Licences and attribution

Third-party code is unchanged from the original app and keeps its licences through
`package.json` / `node_modules` (React, Vite, OpenSheetMusicDisplay, pdf.js, pitchy,
three.js, music21 at build time only, and others). Before a public release the new
repository needs its own `LICENSE` and a generated third-party notices file — see the
report. Each curated piece records its licence and provenance in
`tools/catalog/pieces.json`; the one piece included still needs its transcription
provenance confirmed by the owner.
