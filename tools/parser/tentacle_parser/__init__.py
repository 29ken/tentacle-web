"""Build-time MusicXML -> note-timeline parser for Tentacle Web.

score_pipeline.py and contract.py are VERBATIM copies of the original Tentacle
server's `app/scoring/score_pipeline.py` and `app/scoring/contract.py` (music21
only). They are not ported or rewritten: the web app has no runtime backend, so
the same parser that used to answer `GET /library/{source}/{id}/notes` runs once,
at build time, and its output is bundled as static JSON (see ../build_catalog.py).

This package deliberately does NOT import the server's audio/scoring stack
(librosa etc.) — only the score side is needed.
"""

from .contract import ExpectedNote
from .score_pipeline import (
    get_meter,
    get_repeat_segments,
    get_tempo_bpm,
    get_tempo_map,
    get_title,
    list_parts,
    parse_score,
    solo_part_index,
)

__all__ = [
    "ExpectedNote",
    "get_meter",
    "get_repeat_segments",
    "get_tempo_bpm",
    "get_tempo_map",
    "get_title",
    "list_parts",
    "parse_score",
    "solo_part_index",
]
