#!/usr/bin/env python3
"""Build the static curated library for Tentacle Web.

For every piece in tools/catalog/pieces.json this runs the EXISTING Python MusicXML
parser (tools/parser/tentacle_parser — a verbatim copy of the original server's
score_pipeline) and writes, with no server involved at runtime:

  public/catalog/<id>.timeline.json   the exact payload the server's
                                      GET /library/{source}/{id}/notes used to return
  public/catalog/<id>.musicxml        the notation OSMD renders (title/composer set
                                      from the manifest, a <rights> line added)
  src/catalog/index.json              the piece list the Library imports at build time

Usage (from the repo root):
    tools/.venv/bin/python tools/build_catalog.py [--with-fixtures] [--check]

  --with-fixtures   also build manifest["fixtures"] (test-only pieces used by the
                    grading-comparison harness; never part of a public build)
  --check           parse and report only; write nothing
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from dataclasses import asdict
from pathlib import Path
from xml.sax.saxutils import escape

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
sys.path.insert(0, str(TOOLS / "parser"))

from tentacle_parser import (  # noqa: E402
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    list_parts,
    parse_score,
    solo_part_index,
)

CATALOG_SRC = TOOLS / "catalog"
OUT_PUBLIC = ROOT / "public" / "catalog"
OUT_INDEX = ROOT / "src" / "catalog" / "index.json"

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")


def build_timeline(path: str, tempo_override: float | None) -> dict:
    """Same body as the server's library/api.py::_timeline (default soloist part)."""
    parts = list_parts(path)
    part_index = solo_part_index(path)
    beats_per_measure, pickup_beats = get_meter(path)
    marked = get_tempo_bpm(path)
    return {
        "tempo_bpm": float(tempo_override) if tempo_override else marked,
        # A manifest tempo replaces the file's map: the curated tempo is one decision.
        "tempo_changes": [] if tempo_override else get_tempo_map(path),
        "beats_per_measure": beats_per_measure,
        "pickup_beats": pickup_beats,
        "repeats": get_repeat_segments(path),
        "parts": parts,
        "part_index": part_index,
        "notes": [
            asdict(n)
            for n in parse_score(path, annotate_expressive=True, part_index=part_index, ornaments=False)
        ],
    }


def dress_musicxml(xml: str, piece: dict) -> str:
    """Set the printed title/composer from the manifest and stamp the licence."""
    title = escape(piece["title"])
    composer = escape(piece.get("composer") or "")
    rights = escape(piece.get("license") or "")

    def sub_or_keep(pattern: str, repl: str, text: str) -> tuple[str, bool]:
        new, n = re.subn(pattern, lambda _m: repl, text, count=1, flags=re.S)
        return new, n > 0

    xml, had_title = sub_or_keep(
        r"<movement-title>.*?</movement-title>", f"<movement-title>{title}</movement-title>", xml
    )
    if not had_title:
        xml = re.sub(
            r"(<score-partwise[^>]*>)",
            lambda m: f"{m.group(1)}\n  <movement-title>{title}</movement-title>",
            xml,
            count=1,
        )
    xml, had_composer = sub_or_keep(
        r'<creator type="composer">.*?</creator>',
        f'<creator type="composer">{composer}</creator>',
        xml,
    )
    xml = re.sub(r"\s*<rights>.*?</rights>", "", xml, flags=re.S)
    if rights:
        anchor = '</creator>' if had_composer else "<identification>"
        xml = xml.replace(anchor, f"{anchor}\n    <rights>{rights}</rights>", 1)
    # music21's placeholder part name reads as a bug on the page.
    xml = re.sub(
        r"<part-name>Instrument\d*</part-name>",
        f"<part-name>{escape((piece.get('instrument') or 'violin').capitalize())}</part-name>",
        xml,
    )
    return xml


def renumber_measures(xml: str, first: int) -> str:
    """Give a fragment its printed bar numbers.

    A score assembled by music21 from a bare stream numbers EVERY measure "0", which
    prints a 0 at the head of each system. When the file's numbers carry no
    information (all identical) they are replaced with the running count the parser
    itself reports (`first` = 0 for a pickup bar, else 1). A file with real numbers
    is left exactly as it is.
    """
    numbers = re.findall(r'<measure\b[^>]*\bnumber="([^"]*)"', xml)
    if len(numbers) < 2 or len(set(numbers)) != 1:
        return xml
    counter = iter(range(first, first + len(numbers)))
    return re.sub(
        r'(<measure\b[^>]*\bnumber=")[^"]*(")',
        lambda m: f"{m.group(1)}{next(counter)}{m.group(2)}",
        xml,
    )


def build_piece(piece: dict, fixture: bool, write: bool) -> dict:
    pid = piece["id"]
    if not ID_RE.match(pid):
        raise SystemExit(f"bad piece id {pid!r}: lowercase letters, digits and dashes only")
    src = CATALOG_SRC / piece["source_file"]
    if not src.is_file():
        raise SystemExit(f"{pid}: source file missing: {src}")
    if not fixture and not piece.get("license"):
        raise SystemExit(f"{pid}: a public piece needs a 'license' in pieces.json")

    timeline = build_timeline(str(src), piece.get("tempo_bpm"))
    playable = [n for n in timeline["notes"] if not n["is_rest"]]
    if not playable:
        raise SystemExit(f"{pid}: no playable notes in the solo part")
    measures = [n["measure"] for n in timeline["notes"] if n.get("measure") is not None]
    xml = dress_musicxml(src.read_text(encoding="utf-8"), piece)
    xml = renumber_measures(xml, min(measures) if measures else 1)
    timeline_text = json.dumps(timeline, separators=(",", ":"), ensure_ascii=False)

    if write:
        OUT_PUBLIC.mkdir(parents=True, exist_ok=True)
        (OUT_PUBLIC / f"{pid}.timeline.json").write_text(timeline_text, encoding="utf-8")
        (OUT_PUBLIC / f"{pid}.musicxml").write_text(xml, encoding="utf-8")

    entry = {
        "id": pid,
        "title": piece["title"],
        "composer": piece.get("composer"),
        "instrument": piece.get("instrument", "violin"),
        "license": piece.get("license"),
        "tempo_bpm": timeline["tempo_bpm"],
        "beats_per_measure": timeline["beats_per_measure"],
        "pickup_beats": timeline["pickup_beats"],
        "n_notes": len(playable),
        "n_measures": (max(measures) - min(measures) + 1) if measures else None,
        "has_double_stops": any(len(n.get("chord_hzs") or []) > 1 for n in playable),
        # Content hash of what the app will load: lets the client key its durable
        # timeline cache by content, so a re-encoded piece can never serve stale notes.
        "rev": hashlib.sha256((timeline_text + xml).encode("utf-8")).hexdigest()[:12],
    }
    if fixture:
        entry["fixture"] = True
    print(
        f"  {pid}: {entry['n_notes']} notes, {entry['n_measures']} measures, "
        f"{entry['tempo_bpm']:g} bpm, {entry['beats_per_measure']:g}/bar"
        f"{' (pickup ' + format(entry['pickup_beats'], 'g') + ')' if entry['pickup_beats'] else ''}"
        f"{', double stops' if entry['has_double_stops'] else ''}{'  [fixture]' if fixture else ''}"
    )
    return entry


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--with-fixtures", action="store_true")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()

    manifest = json.loads((CATALOG_SRC / "pieces.json").read_text(encoding="utf-8"))
    write = not args.check
    if write and OUT_PUBLIC.exists():
        for old in OUT_PUBLIC.glob("*"):
            if old.suffix in (".json", ".musicxml"):
                old.unlink()

    print("curated pieces:")
    entries = [build_piece(p, fixture=False, write=write) for p in manifest["pieces"]]
    if args.with_fixtures:
        print("fixtures (test-only):")
        entries += [build_piece(p, fixture=True, write=write) for p in manifest.get("fixtures", [])]

    ids = [e["id"] for e in entries]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate piece ids in pieces.json")
    if write:
        OUT_INDEX.parent.mkdir(parents=True, exist_ok=True)
        OUT_INDEX.write_text(json.dumps({"version": 1, "pieces": entries}, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {len(entries)} piece(s) -> {OUT_PUBLIC.relative_to(ROOT)}/, {OUT_INDEX.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
