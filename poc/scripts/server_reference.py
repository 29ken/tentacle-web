#!/usr/bin/env python3
"""Reference analysis of a recorded take by the ORIGINAL Tentacle server engine.

Proof-of-concept tooling only — it is NOT part of the web app. It imports the
original server's scoring package in place (read-only) and mirrors
`app/main.py::_analyze_impl` step for step, so the numbers are what `POST /analyze`
would have returned for the same take. The output is compared with the browser's
on-device grading by compare.mjs; neither engine is treated as ground truth.

Run with the original repo's server venv:

  TENTACLE_SERVER_DIR=~/Developer/tentacles/tentacles-app/apps/server \
  $TENTACLE_SERVER_DIR/.venv/bin/python poc/scripts/server_reference.py \
      --score <file.musicxml> --take <audio> --name <label> [--click-bpm 120] [--a4 440]

Writes poc/findings/server/<name>.json with two gradings of the same take:
  "auto"   auto-tempo, no click grid   (what "Score a recording" does)
  "click"  auto-tempo + click_bpm      (what a LIVE take's "Get full report" did)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import warnings
from dataclasses import asdict
from pathlib import Path

SERVER = Path(os.environ.get("TENTACLE_SERVER_DIR", "")).expanduser()
if not (SERVER / "app" / "scoring").is_dir():
    raise SystemExit("set TENTACLE_SERVER_DIR to the original repo's apps/server directory")
sys.path.insert(0, str(SERVER))
warnings.filterwarnings("ignore")

from app.scoring import (  # noqa: E402
    ChordAnalyzer,
    analyze_audio_tracks,
    attach_note_metrics,
    audio_quality,
    build_analysis,
    build_report,
    detect_onsets,
    fit_tempo_from_onsets,
    get_tempo_bpm,
    leading_silence_ms,
    parse_score,
)
from app.scoring.scoring import bands_for_level  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "findings" / "server"


def grade(score: str, take: str, a4: float, click_bpm: float | None, score_bpm: float | None) -> dict:
    bpm = score_bpm or get_tempo_bpm(score)
    expected = parse_score(score, annotate_expressive=False)
    points, raw_points = analyze_audio_tracks(take, engine=None, instrument=None)
    onsets = detect_onsets(take)
    marked = bpm
    bpm = fit_tempo_from_onsets(expected, onsets, bpm, points=points)
    report = build_report(
        expected, bpm, points, onsets, a4, False,
        chord_analyzer=ChordAnalyzer(take), bands=bands_for_level(None), grade_bpm=click_bpm,
    )
    report.tempo_bpm = round(bpm, 2)
    report.timing_bpm = round(click_bpm or bpm, 2)
    report.audio_offset_ms = round(leading_silence_ms(take), 1)
    report.warnings = audio_quality(take)
    attach_note_metrics(report, expected, bpm, points, onsets, take, engine=None, raw_points=raw_points)
    report.analysis = build_analysis(report, engine=None)
    out = asdict(report)
    out["_score_bpm"] = marked
    out["_onsets_ms"] = [round(float(o), 1) for o in onsets]
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--score", required=True)
    ap.add_argument("--take", required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--a4", type=float, default=440.0)
    ap.add_argument("--click-bpm", type=float, default=None)
    ap.add_argument("--score-bpm", type=float, default=None,
                    help="tempo to assume when the score carries no marking (the catalog tempo)")
    args = ap.parse_args()

    result = {
        "name": args.name,
        "score": os.path.basename(args.score),
        "take": os.path.basename(args.take),
        "a4": args.a4,
        "auto": grade(args.score, args.take, args.a4, None, args.score_bpm),
    }
    if args.click_bpm:
        result["click"] = grade(args.score, args.take, args.a4, args.click_bpm, args.score_bpm)
    lead = result["auto"]["audio_offset_ms"]
    onsets = result["auto"]["_onsets_ms"]
    # Where the first note starts in the ORIGINAL file (onsets share the
    # silence-trimmed zero point) — the simulated player enters on the beat with it.
    result["first_onset_ms_in_file"] = round(lead + (onsets[0] if onsets else 0.0), 1)
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{args.name}.json"
    path.write_text(json.dumps(result, indent=1), encoding="utf-8")
    a = result["auto"]
    print(f"{args.name}: overall {a['overall_score']} pitch {a['pitch_score']} rhythm {a['rhythm_score']} "
          f"tempo {a['tempo_bpm']} lead {lead} ms first onset {result['first_onset_ms_in_file']} ms -> {path}")
    if "click" in result:
        c = result["click"]
        print(f"  on the {args.click_bpm:g} bpm click grid: overall {c['overall_score']} pitch {c['pitch_score']} rhythm {c['rhythm_score']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
