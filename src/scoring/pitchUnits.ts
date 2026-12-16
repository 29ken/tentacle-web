/**
 * Pitch units — what a take's intonation is counted in.
 *
 * A single note is one pitch to get right, so it is one unit. A double stop is two
 * (or more) pitches stopped at once, and each voice the analysis can read is a unit of
 * its own: the lowest voice says how far the pair sits from concert pitch, each upper
 * voice says how pure its interval is. Every figure built from intonation — the pitch
 * score, completeness, a bar's credit on the heatmap, the weakest bars the practice
 * plan drills, the weakest-notes line — is an average or a ranking over THESE units,
 * so they cannot disagree about whether a double stop was in tune.
 *
 * Three things a voice can be:
 *   measured     — it was found and has a cents reading;
 *   missing      — it could have been read and was not there (a unit, with no reading);
 *   unmeasurable — its fundamental sits on a lower voice's harmonic (unison, octave,
 *                  twelfth), so no microphone can separate it. NOT a unit: it neither
 *                  earns credit nor costs any, because nothing was learned about it.
 *
 * This module is the report-side half (it reads `NoteResult`); the take-side half is
 * `livePitchUnits` in live/liveScoring.ts. Both apply the same rule.
 */
import type { NoteGrade, NoteResult } from "../api/client.ts";
import { ZERO_CREDIT_CENTS } from "./grade.ts";

export interface ReportPitchUnit {
  /** Which pitch this is ("B4"), for naming the weak voice of a double stop. */
  name: string;
  /** Signed cents, or null when the pitch was expected and not found. */
  cents: number | null;
  grade: NoteGrade;
}

/** The units one reported note contributes (empty for a rest). */
export function reportPitchUnits(r: NoteResult): ReportPitchUnit[] {
  if (r.pitch_name === "rest") return [];
  const chord = r.chord_notes;
  if (chord && chord.length > 0) {
    // `assumed` marks a voice that was not measured (it shares a lower voice's
    // partial); whatever cents it carries is the lower voice's, not its own.
    const units = chord
      .filter((p) => !p.assumed)
      .map((p) => ({ name: p.pitch_name, cents: p.cents_off, grade: p.grade }));
    if (units.length > 0) return units;
  }
  return [{ name: r.pitch_name, cents: r.cents_off, grade: r.grade }];
}

/** Strict closeness credit, 0-100: full at 0¢, none at ZERO_CREDIT_CENTS, and none for
 *  a pitch that was not found. The bar-level formula the server's weakest-measures and
 *  the heatmap have always used. */
export function strictCredit(cents: number | null): number {
  if (cents == null) return 0;
  return Math.max(0, 100 * (1 - Math.min(Math.abs(cents), ZERO_CREDIT_CENTS) / ZERO_CREDIT_CENTS));
}

/** Mean strict credit over every unit of the given notes (null when there are none). */
export function meanStrictCredit(notes: readonly NoteResult[]): number | null {
  const credits = notes.flatMap((r) => reportPitchUnits(r).map((u) => strictCredit(u.cents)));
  return credits.length ? credits.reduce((s, c) => s + c, 0) / credits.length : null;
}

/** Was any pitch of this note actually measured? */
export function isHeard(r: NoteResult): boolean {
  return reportPitchUnits(r).some((u) => u.cents != null);
}

const GRADE_RANK: Record<string, number> = { green: 0, yellow: 1, red: 2, missing: 3 };

/**
 * The unit that makes a note as weak as it is: the worst-graded one, and among equals
 * the one furthest out. For a double stop this is the voice to fix — so the cents shown
 * beside a red double stop are the red voice's, not the in-tune one's.
 */
export function weakestUnit(r: NoteResult): ReportPitchUnit | null {
  const units = reportPitchUnits(r);
  if (units.length === 0) return null;
  return units.reduce((worst, u) => {
    const d = (GRADE_RANK[u.grade] ?? 0) - (GRADE_RANK[worst.grade] ?? 0);
    if (d !== 0) return d > 0 ? u : worst;
    return Math.abs(u.cents ?? 0) > Math.abs(worst.cents ?? 0) ? u : worst;
  });
}
