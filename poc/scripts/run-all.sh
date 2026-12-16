#!/bin/sh
# Re-create every browser run the findings are built from (about 15 minutes, real time:
# each take is played to the app at normal speed). Run from the repo root after:
#   npm run build                      (production bundle -> dist/)
#   sh poc/scripts/build-fixtures.sh   (test-only bundle  -> poc/dist-fixtures/)
# Needs the recordings in poc/audio/ (not part of the repo — see README.md).
set -u
cd "$(dirname "$0")/../.."
fx() { # name, piece title fragment, take, first onset (ms, from the server reference), bpm
  node poc/scripts/acceptance.mjs --dist poc/dist-fixtures --fixture --no-shots \
    --name "$1" --piece "$2" --take "poc/audio/$3.wav" --first-onset "$4" --bpm "$5" --count-in 4 \
    | grep -E "FAIL|ALL 10|NOT ALL|ABORT" | sed "s/^/[$1] /"
}
# The acceptance run proper: production bundle, the curated piece, with screenshots.
node poc/scripts/acceptance.mjs --name minuet | sed "s/^/[minuet] /"
# The same take through headphones (the mic never hears the app's click).
node poc/scripts/acceptance.mjs --name minuet-headphones --bleed 0 --no-shots | grep -E "FAIL|ALL 10|NOT ALL|ABORT" | sed "s/^/[minuet-headphones] /"
# Timing sensitivity: the same take entering a fixed amount early / late.
for off in -40 40 80; do
  node poc/scripts/acceptance.mjs --name "minuet-offset$off" --player-offset "$off" --no-shots \
    | grep -E "FAIL|ALL 10|NOT ALL|ABORT" | sed "s/^/[minuet-offset$off] /"
done
# The recording contains no metronome, so "on the click" above is only where this harness
# put the click (beat one on the take's first note). The fair test of the scoring's SHAPE
# is around the take's own centre: shift the player by the first run's median reading so
# the engine's median lands on the click, then enter 40 ms early / late of THAT.
centre=$(node -e 'const r=JSON.parse(require("fs").readFileSync("poc/findings/runs/minuet.json","utf8"));const t=r.savedRun.detail.notes.map(n=>n.timing_ms_off).filter(x=>x!=null).sort((a,b)=>a-b);console.log(Math.round(-t[Math.floor(t.length/2)]))')
echo "[minuet] engine's median reading at the first-note anchor: $((0 - centre)) ms -> centred runs shift the player by $centre ms"
for d in -40 0 40; do
  node poc/scripts/acceptance.mjs --name "minuet-centred$( [ "$d" = 0 ] || echo "$d" | sed 's/^4/+4/')" --player-offset "$((centre + d))" --no-shots \
    | grep -E "FAIL|ALL 10|NOT ALL|ABORT" | sed "s/^/[minuet-centred $d] /"
done
# Existing exercise takes with a known, deliberate error (test-only sheets).
fx fx-int-clean "D major scale, in tune" val_int_clean 2389.3 60
fx fx-int-sharp3 "F sharps played sharp" val_int_sharp3 2517.3 60
fx fx-notes-wrong "Twinkle reference" val_notes_wrong 3370.7 80
fx fx-notes-octaveslip "Twinkle reference" val_notes_octaveslip 3093.3 80
fx fx-ds-open "open-string fifths" val_ds_open 2016.0 60
fx fx-ds-detune "sixth with a sharp B" val_ds_detune 3786.7 60
fx fx-vib-normal "two long notes with vibrato" val_vib_normal 3669.4 60
node poc/scripts/compare.mjs
