/**
 * The live grader's scoring rules — pure (no React, no stores, no audio), so the same
 * inputs always give the same numbers and the rules can be tested without a browser.
 * `useLiveScore.ts` collects the readings during a take and re-exports everything here.
 */
import { isMasked } from "./chordReader.ts";
import { MIN_RHYTHM_COVERAGE } from "./liveMetrics.ts";
import { targetHzFor, type PlayTimeline, type TimelineNote } from "./timeline.ts";
import {
  centsCredit,
  driftBands,
  gradeCents,
  overallScore,
  round1,
  timingCredit,
  type Bands,
  type Grade,
} from "../scoring/grade.ts";

/** Grade of a single timeline slot. "rest" = not played, excluded from the score. */
export type LiveGrade = Grade | "missing" | "rest" | null;

/** One voice of a double stop, graded on its own (low→high in `LiveNoteState.voices`).
 *  `cents` is drift-from-concert for the anchor, interval-vs-just for upper voices
 *  (see chordVoiceCents); a masked/unheard voice is `{ grade: "missing", cents: null }`. */
export interface LiveVoice {
  grade: LiveGrade;
  cents: number | null;
}

/** Weakest-first rank for folding voice grades into the parent (higher = worse),
 *  mirroring the server's _GRADE_RANK. */
const LIVE_GRADE_RANK: Record<string, number> = { green: 0, yellow: 1, red: 2, missing: 3 };

export interface LiveNoteState {
  note: string;
  isRest: boolean;
  grade: LiveGrade; // null = not yet reached
  cents: number | null;
  /** Per-voice breakdown for a double stop (low→high), else absent. The parent
   *  `grade` is the weakest voice that counts and `cents` the first voice heard (the
   *  anchor's). Anything that turns intonation into a NUMBER must go through
   *  `livePitchUnits`, which counts every readable voice — the parent `cents` alone
   *  says nothing about the upper voice. */
  voices?: LiveVoice[];
  /** Peak-to-peak vibrato swing measured for this note, cents (null = not played). */
  extentCents: number | null;
  /** Onset offset vs the beat, ms (+ = late/dragging, − = early/rushing).
   *  Pinned live by boundary carryover when a neighbour's pitch crosses the
   *  window edge (see finalizeNote); every remaining played note is filled at
   *  finish from the raw-frame onset track (see onsets.ts), so repeated notes,
   *  detached bows, and entries after rests measure too. Null = no onset evidence. */
  timingMs?: number | null;
}

/**
 * The take's three parts, kept separate.
 *
 * `liveOverall` fuses these into one number — equal pitch/rhythm weight, then
 * completeness scales the whole result (see overallScore in grade.ts) — which is
 * why a beginner's score barely moves: a shaky note is docked on pitch AND drags
 * completeness across the whole take, so clean rhythm alone can't lift it far.
 * Reporting them apart is what lets a player see WHICH of the three moved, without
 * touching the fused number that XP, badges, personal bests and the gradebook are
 * all built on.
 */
export interface ScoreParts {
  /** Mean cents-credit over the notes actually heard, 0-100. */
  pitch: number;
  /** Heard ÷ playable, 0-1 — a missed note costs you here, not in `pitch`. */
  completeness: number;
  /** Mean timing credit 0-100, or null when no onset was measurable. */
  rhythm: number | null;
  /** The fused score of record: completeness · (PITCH_WEIGHT·pitch + RHYTHM_WEIGHT·rhythm) — see overallScore in grade.ts. */
  overall: number;
}

/**
 * Grade one double stop from its per-voice readings (low→high; null = that voice was
 * never found in the mix). Pure — `applyChordGrade` feeds it the take's buffers.
 *
 * The anchor (lowest voice) is graded on DRIFT from concert pitch with the looser
 * drift band and the expressive allowance; each upper voice on its INTERVAL against
 * the just size with the tight band, strictly — see `chordVoiceCents`. The note's own
 * grade is the weakest voice that counts, and its `cents` the first voice heard.
 *
 * Returns null when no voice counts at all (every voice masked and unheard), so the
 * caller keeps the monophonic grade it already had.
 */
export function gradeChordVoices(
  voiceCents: readonly (number | null)[],
  note: TimelineNote,
  a4: number,
  expressive: boolean,
  bands: Bands,
): { grade: LiveGrade; cents: number | null; voices: LiveVoice[] } | null {
  const targets = note.chordHzs440;
  if (!targets || targets.length < 2 || voiceCents.length < targets.length) return null;
  const drift = driftBands(bands);
  const voices: LiveVoice[] = targets.map((_, v) => {
    const c = voiceCents[v];
    if (c == null) return { grade: "missing", cents: null };
    const grade =
      v === 0
        ? gradeCents(c, targetHzFor(note, a4), expressive, note.expressiveBonus ?? 0, drift)
        : gradeCents(c, undefined, false, 0, bands);
    return { grade, cents: c };
  });
  // Parent = weakest voice that counts. A masked-and-unheard voice is dropped (we
  // couldn't measure it); everything else (heard, or genuinely absent) counts.
  const counted = voices.filter((vv, v) => vv.cents != null || !isMasked(targets, v));
  if (counted.length === 0) return null;
  const grade = counted.reduce<LiveGrade>(
    (worst, vv) => (LIVE_GRADE_RANK[vv.grade as string] > LIVE_GRADE_RANK[worst as string] ? vv.grade : worst),
    counted[0].grade,
  );
  return { grade, cents: voices.find((vv) => vv.cents != null)?.cents ?? null, voices };
}

/** One pitch a take is marked on — see scoring/pitchUnits.ts for the rule. */
export interface PitchUnit {
  /** Signed cents; null = the pitch was expected, could have been read, and was not found. */
  cents: number | null;
  /** 0-100 closeness credit, on the same effective cents as the unit's colour; null = not found. */
  credit: number | null;
}

/**
 * The pitch units one live note contributes to the score.
 *
 *   single note            → one unit (its cents, or null when it was not heard);
 *   double stop, per voice → one unit each, EXCEPT a voice that is both unread and
 *                            unreadable (it sits on a lower voice's harmonic), which is
 *                            left out: nothing was measured, so nothing is scored.
 *
 * Each voice's credit uses exactly what its colour used (gradeChordVoices): the lowest
 * voice its drift from concert pitch with the note's expressive allowance, an upper
 * voice its interval error, strictly. So a double stop is marked on BOTH of the things
 * that make it in tune — where the pair sits, and how pure the interval is — and moving
 * either voice moves the score.
 *
 * A double stop the reader never resolved (no `voices`) falls back to the single
 * monophonic reading, as it always has.
 */
export function livePitchUnits(
  n: LiveNoteState,
  note: TimelineNote,
  a4: number,
  expressive: boolean,
): PitchUnit[] {
  if (n.isRest || note.isRest) return [];
  const anchorCredit = (cents: number) =>
    centsCredit(cents, targetHzFor(note, a4), expressive, note.expressiveBonus ?? 0);
  const targets = note.chordHzs440;
  if (!n.voices || !targets || targets.length < 2 || n.voices.length !== targets.length) {
    return [{ cents: n.cents, credit: n.cents != null ? anchorCredit(n.cents) : null }];
  }
  const units: PitchUnit[] = [];
  n.voices.forEach((v, k) => {
    if (v.cents == null) {
      if (!isMasked(targets, k)) units.push({ cents: null, credit: null }); // genuinely missing
      return; // masked and unread: unmeasurable, not a unit
    }
    units.push({ cents: v.cents, credit: k === 0 ? anchorCredit(v.cents) : centsCredit(v.cents) });
  });
  return units;
}

/**
 * The take's score, in its three parts. Pitch is the mean closeness of every pitch that
 * was measured; a pitch that was expected and not heard costs completeness instead — a
 * take that skips half the piece must not score like one that nailed what little it
 * played. Counted in pitch units (see {@link livePitchUnits}).
 *
 * `onlyGraded` is for "Stop & analyze": score just the notes actually reached
 * (grade !== null) and ignore the rest of the piece, so stopping early doesn't
 * tank the score with not-yet-played notes counted as missed.
 */
export function liveParts(
  notes: readonly LiveNoteState[],
  tl: PlayTimeline,
  a4: number,
  expressive: boolean,
  onlyGraded = false,
): ScoreParts {
  const playable = notes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => !n.isRest && (!onlyGraded || n.grade !== null));
  if (playable.length === 0) {
    return { pitch: 0, completeness: 0, rhythm: null, overall: 0 };
  }

  // Mirrors the server's build_report step for step (scoring.py), including WHERE it
  // rounds — pitch_score and rhythm are each rounded to 1dp BEFORE being combined.
  //   pitch_score  = mean cents-credit over the pitches we actually measured
  //   completeness = measured / measurable   (a missed pitch costs you here)
  //   overall      = completeness * (0.5 * pitch_score + 0.5 * rhythm)   [v2]
  // Counted in PITCH UNITS (see livePitchUnits): one per single note, one per readable
  // voice of a double stop. For a piece of single notes that is exactly "per note".
  const units = playable.map(({ n, i }) => livePitchUnits(n, tl.notes[i], a4, expressive));
  const all = units.flat();
  const measured = all.filter((u): u is PitchUnit & { credit: number } => u.credit != null);
  const pitchScore = measured.length
    ? round1(measured.reduce((s, u) => s + u.credit, 0) / measured.length)
    : 0;
  const completeness = all.length ? measured.length / all.length : 0;
  // A double stop is still ONE event in time: rhythm is counted in notes heard.
  const heardNotes = units.filter((us) => us.some((u) => u.credit != null)).length;

  // Rhythm is withheld — not scored 0 — when too few of the notes we heard were
  // actually timed. The same MIN_RHYTHM_COVERAGE already withholds the WORDS
  // (summarizeTimingCovered); leaving the NUMBER ungated let a take the detector
  // couldn't follow be marked from a stray onset or two. Measured on the `soft`
  // bundle: 1 of 15 notes timed, that one reading 441 ms out, rhythm 0.0 — and
  // since overall is completeness·(½·pitch + ½·rhythm), a pianissimo take lost
  // half its score to a verdict the app itself called untrustworthy. null falls
  // back to pitch alone, which `overallScore` already handles.
  const timings = playable.map(({ n }) => n.timingMs).filter((t): t is number => t != null);
  const covered = heardNotes === 0 || timings.length / heardNotes >= MIN_RHYTHM_COVERAGE;
  const rhythm =
    timings.length && covered
      ? round1(timings.reduce((s, t) => s + timingCredit(t), 0) / timings.length)
      : null;
  return {
    pitch: pitchScore,
    completeness,
    rhythm,
    overall: overallScore(pitchScore, rhythm, completeness),
  };
}

/** The fused score of record. Kept as its own export so every existing caller —
 *  and the server-parity tests — go on seeing exactly the same number. */
export function liveOverall(
  notes: readonly LiveNoteState[],
  tl: PlayTimeline,
  a4: number,
  expressive: boolean,
  onlyGraded = false,
): number {
  return liveParts(notes, tl, a4, expressive, onlyGraded).overall;
}
