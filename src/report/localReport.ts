/**
 * The on-device Performance Report.
 *
 * The original app sent a finished take to the server (`POST /analyze`) for its deep
 * report. Tentacle Web has no server, so the report is built HERE, from what the live
 * grader already measured during the take:
 *
 *   - the per-note live results (cents, grade, timing, double-stop voices), and
 *   - the take's raw frame log (`useLiveScore.rhythmBundle()` — one
 *     [beat, hz, clarity, rms, voiced] row per ~21 ms analysis hop).
 *
 * It produces the SAME `PerformanceReport` shape the server did, so every existing
 * report component (ReportSummary, PracticePlan, AnnotatedScore, Heatmap, ReportNotes,
 * the history detail view) renders it unchanged. The take-level aggregates and the
 * recommendation rules mirror the server's `scoring/analysis.py::build_analysis` and
 * `_recommendations` threshold-for-threshold, so a figure means the same thing in
 * both — but nothing here re-grades the audio: the note grades ARE the live grades.
 *
 * What the browser cannot measure as well as the offline engine is said so, per
 * measurement, in `coverage` — never silently dropped and never shown as a number
 * that looks as trustworthy as the rest.
 *
 * Pure (no React, no stores, no audio): the same inputs always give the same report.
 */
import type {
  MeasurementCoverage,
  NoteGrade,
  NoteMetrics,
  NoteResult,
  PerformanceReport,
  PitchResult,
  ReportAnalysis,
} from "../api/client.ts";
import { isMasked } from "../live/chordReader.ts";
import { justIntervalCents } from "../scoring/grade.ts";
import { isHeard, meanStrictCredit, weakestUnit } from "../scoring/pitchUnits.ts";
import { liveNoteResults } from "../live/liveReport.ts";
import { countInBeatsFor, type PlayTimeline, type TimelineNote } from "../live/timeline.ts";
import type { LiveNoteState, LiveTone, ScoreParts } from "../live/useLiveScore.ts";

// ---- thresholds shared with the server (scoring/analysis.py) -------------------
const SHARP_FLAT_CENTS = 15;
const TENDENCY_FLAG_CENTS = 7;
const STEADY_FLAG_CENTS = 20;
const TIMING_LEAN_MS = 30;
const MIN_TIMED_NOTES = 4;
const WEAK_MEASURE_SCORE = 85;
const VIBRATO_MIN_MS = 350;
const VIBRATO_MIN_RATE_HZ = 3;
const VIBRATO_MAX_RATE_HZ = 9;
const VIBRATO_MIN_EXTENT_CENTS = 8;
const VIBRATO_SLOW_STRICT_HZ = 3.5;
const VIBRATO_SLOW_MAX_CV = 0.55;

// ---- on-device measurement limits ----------------------------------------------
/** The pitch detector's analysis window (public/worklets/pitch-processor.js). */
const PITCH_WINDOW_SAMPLES = 4096;
const DEFAULT_SAMPLE_RATE = 48_000;
/** Frames this far (cents) from the note's own centre are a neighbour bleeding in. */
const NOTE_FRAME_GUARD_CENTS = 100;
/** A note needs at least this many clean frames before its contour is read. */
const MIN_CONTOUR_FRAMES = 10;
/** Vibrato is only reported for the take when at least this many held notes were
 *  readable — one or two notes do not make a habit. */
const MIN_VIBRATO_NOTES = 3;
/** Edge of each note skipped before reading its contour (the attack and release are
 *  where the previous/next pitch still sounds). */
const CONTOUR_TRIM_FRAC = 0.15;

export interface LocalReportInput {
  /** The finished run's per-note live results (index-aligned with `timeline.notes`). */
  notes: readonly LiveNoteState[];
  parts: ScoreParts | null;
  overall: number | null;
  tone: LiveTone | null;
  a4: number;
  /** Stopped early ("Stop & analyze"): only the notes reached are reported. */
  partial: boolean;
  /** The timeline that was played (a bar-range slice is already rebased to 0). */
  timeline: PlayTimeline;
  /** Beats to add to map a sliced run back onto the full score (PlayAlong's `lo`). */
  beatOffset?: number;
  /** `useLiveScore.rhythmBundle()` — the take's frame log. Null = contours unmeasured. */
  bundle?: string | null;
  /** The mic AudioContext rate, for the vibrato-extent window correction. */
  sampleRate?: number;
  /** How far into the take's recording beat 0 falls (useLiveScore.recordingLeadMs),
   *  so "hear your take" can walk a cursor along the annotated sheet. */
  recordingLeadMs?: number | null;
}

interface Frame {
  beat: number;
  hz: number;
  clarity: number;
  rms: number;
  voiced: boolean;
}

const round = (x: number, places = 1): number => {
  const p = Math.pow(10, places);
  return Math.round(x * p) / p;
};

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Linear-interpolated percentile (numpy's default), p in 0..100. */
function percentile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 1) return s[0];
  const pos = ((s.length - 1) * p) / 100;
  const lo = Math.floor(pos);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Octave-folded cents from `hz` to `target` (the live grader is octave-invariant). */
function foldedCents(hz: number, target: number): number {
  const c = 1200 * Math.log2(hz / target);
  return c - 1200 * Math.round(c / 1200);
}

export function parseFrames(bundle: string | null | undefined): Frame[] {
  if (!bundle) return [];
  try {
    const rows = (JSON.parse(bundle) as { frames?: unknown }).frames;
    if (!Array.isArray(rows)) return [];
    const out: Frame[] = [];
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 5) continue;
      const [beat, hz, clarity, rms, voiced] = r as number[];
      if (!Number.isFinite(beat)) continue;
      out.push({ beat, hz, clarity, rms, voiced: voiced === 1 });
    }
    return out;
  } catch {
    return [];
  }
}

/** The mic context's sample rate, backed out of the bundle's pipeline delay
 *  (pitchPipelineDelayMs = one analysis window, in ms). */
function bundleSampleRate(bundle: string | null | undefined): number | null {
  if (!bundle) return null;
  try {
    const ms = (JSON.parse(bundle) as { pipelineMs?: unknown }).pipelineMs;
    if (typeof ms !== "number" || !(ms > 0)) return null;
    const sr = (PITCH_WINDOW_SAMPLES * 1000) / ms;
    return sr >= 8000 && sr <= 192_000 ? sr : null;
  } catch {
    return null;
  }
}

/**
 * Port of the server's `_vibrato`: rate from the median gap between interpolated
 * mean-crossings of the detrended contour; extent as its 5th..95th percentile swing.
 * Returns null when there is no believable vibrato.
 *
 * One on-device difference, applied to EXTENT only: each pitch reading is the average
 * over an 85 ms window, which flattens an oscillation by |sinc(rate x window)| — about
 * 0.75 at 5 Hz. The measured swing is divided by that factor (floored at 0.4 so a
 * fast, shallow wobble cannot be inflated without limit). That is why the on-device
 * extent is always labelled approximate.
 */
export function vibratoFromContour(
  timesS: readonly number[],
  cents: readonly number[],
  windowS: number,
): { rateHz: number; extentCents: number } | null {
  const n = cents.length;
  if (n < 6 || timesS[n - 1] <= timesS[0]) return null;
  // Least-squares line (remove the slow drift: measure the oscillation, not the slide).
  const mt = timesS.reduce((s, t) => s + t, 0) / n;
  const mc = cents.reduce((s, c) => s + c, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (timesS[i] - mt) * (cents[i] - mc);
    den += (timesS[i] - mt) ** 2;
  }
  const slope = den > 0 ? num / den : 0;
  const osc = cents.map((c, i) => c - (mc + slope * (timesS[i] - mt)));

  const crossings: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = osc[i] === 0 ? 1e-9 : osc[i];
    const b = osc[i + 1] === 0 ? 1e-9 : osc[i + 1];
    if (a > 0 === b > 0) continue;
    const frac = a / (a - b);
    crossings.push(timesS[i] + frac * (timesS[i + 1] - timesS[i]));
  }
  if (crossings.length < 3) return null;
  const gaps: number[] = [];
  for (let i = 1; i < crossings.length; i++) {
    const g = crossings[i] - crossings[i - 1];
    if (g > 1e-6) gaps.push(g);
  }
  if (gaps.length === 0) return null;
  const rate = 1 / (2 * median(gaps));
  if (!(rate >= VIBRATO_MIN_RATE_HZ && rate <= VIBRATO_MAX_RATE_HZ)) return null;
  if (rate < VIBRATO_SLOW_STRICT_HZ && gaps.length > 1) {
    const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((s, g) => s + (g - mean) ** 2, 0) / gaps.length);
    if (mean > 0 && sd / mean > VIBRATO_SLOW_MAX_CV) return null;
  }
  const raw = percentile(osc, 95) - percentile(osc, 5);
  const x = Math.PI * rate * windowS;
  const attenuation = Math.max(0.4, x > 1e-6 ? Math.abs(Math.sin(x) / x) : 1);
  const extent = raw / attenuation;
  if (extent < VIBRATO_MIN_EXTENT_CENTS) return null;
  return { rateHz: round(rate, 2), extentCents: round(extent, 1) };
}

/** Printed measure of a note: the parser's own number, else derived from the meter. */
function measureOf(tl: TimelineNote, play: PlayTimeline, beatOffset: number): number {
  if (tl.measure != null) return tl.measure;
  const per = play.beatsPerMeasure > 0 ? play.beatsPerMeasure : 4;
  const beat = beatOffset + tl.beatStart;
  // A whole-piece run knows its pickup; the pickup bar prints as measure 0.
  const pickup = beatOffset === 0 ? play.pickupBeats || 0 : 0;
  if (pickup > 0 && beat < pickup - 1e-6) return 0;
  return Math.floor((beat - pickup + 1e-6) / per) + 1;
}

interface NoteContour {
  metrics: NoteMetrics;
  /** Long enough, and cleanly enough tracked, that vibrato was actually looked for. */
  vibratoEligible: boolean;
}

function contourFor(
  frames: readonly Frame[],
  tl: TimelineNote,
  targetHz: number,
  beatMs: number,
  windowS: number,
): NoteContour | null {
  if (tl.isRest || targetHz <= 0) return null;
  const durMs = tl.durationBeats * beatMs;
  const lo = tl.beatStart + tl.durationBeats * CONTOUR_TRIM_FRAC;
  const hi = tl.beatStart + tl.durationBeats * (1 - CONTOUR_TRIM_FRAC);
  const inWindow = frames.filter((f) => f.beat >= lo && f.beat < hi);
  if (inWindow.length === 0) return null;

  const loud = inWindow.filter((f) => f.rms > 0);
  const meanRms = loud.length ? loud.reduce((s, f) => s + f.rms, 0) / loud.length : 0;
  const loudnessDb = meanRms > 0 ? round(20 * Math.log10(meanRms), 1) : null;

  const voiced = inWindow.filter((f) => f.voiced && f.hz > 0);
  const pts = voiced.map((f) => ({ t: (f.beat * beatMs) / 1000, c: foldedCents(f.hz, targetHz) }));
  const centre = pts.length ? median(pts.map((p) => p.c)) : 0;
  const clean = pts.filter((p) => Math.abs(p.c - centre) <= NOTE_FRAME_GUARD_CENTS);

  const eligible = durMs >= VIBRATO_MIN_MS && clean.length >= MIN_CONTOUR_FRAMES;
  const vib = eligible
    ? vibratoFromContour(
        clean.map((p) => p.t),
        clean.map((p) => p.c),
        windowS,
      )
    : null;
  let steadiness: number | null = null;
  if (clean.length >= 3) {
    const m = clean.reduce((s, p) => s + p.c, 0) / clean.length;
    steadiness = round(Math.sqrt(clean.reduce((s, p) => s + (p.c - m) ** 2, 0) / clean.length), 1);
  }
  return {
    vibratoEligible: eligible,
    metrics: {
      vibrato_rate_hz: vib?.rateHz ?? null,
      vibrato_extent_cents: vib?.extentCents ?? null,
      steadiness_cents: steadiness,
      drift_cents: null,
      loudness_db: loudnessDb,
      // Slides, scoops and land-then-correct are read by the offline engine from a
      // 10 ms contour; the on-device 21 ms / 85 ms-window track cannot resolve them.
      intonation_gesture: null,
    },
  };
}

/** A double stop's voices as the report's `chord_notes` (low to high). */
function chordNotes(n: LiveNoteState, tl: TimelineNote, a4: number): PitchResult[] | undefined {
  const targets = tl.chordHzs440;
  if (!targets || targets.length < 2 || !n.voices || n.voices.length !== targets.length) return undefined;
  const names = tl.display.split("+");
  const at = targets.map((hz) => hz * (a4 / 440));
  // An upper voice's cents are its interval error against the JUST size above the
  // lower voice as it actually sounded (chordVoiceCents), so that — not the equal-
  // tempered target — is what the reading has to be laid over to recover the pitch.
  const anchorCents = n.voices[0].cents;
  const anchorHz = anchorCents != null ? at[0] * Math.pow(2, anchorCents / 1200) : null;
  const referenceHz = (i: number): number => {
    if (i === 0 || anchorHz == null) return at[i];
    const semis = Math.round((1200 * Math.log2(at[i] / at[0])) / 100);
    return anchorHz * Math.pow(2, justIntervalCents(semis) / 1200);
  };
  return n.voices.map((v, i): PitchResult => {
    const target = round(at[i]);
    const name = names[i] ?? `voice ${i + 1}`;
    if (v.cents != null) {
      const grade: NoteGrade =
        v.grade === "green" || v.grade === "yellow" || v.grade === "red" ? v.grade : "missing";
      return {
        pitch_name: name,
        target_hz: target,
        detected_hz: round(referenceHz(i) * Math.pow(2, v.cents / 1200)),
        cents_off: Math.round(v.cents),
        grade,
      };
    }
    // Unheard. A voice sitting on a harmonic of a lower one (unison/octave/twelfth)
    // cannot be separated from it in the mix — say "assumed", not "missing".
    const masked = isMasked(at, i);
    const lower = n.voices![0];
    const lowerGrade: NoteGrade =
      lower.grade === "green" || lower.grade === "yellow" || lower.grade === "red" ? lower.grade : "missing";
    return {
      pitch_name: name,
      target_hz: target,
      detected_hz: null,
      cents_off: null,
      grade: masked ? lowerGrade : "missing",
      ...(masked ? { assumed: true } : {}),
    };
  });
}

/** Same rules, thresholds and wording as the server's `_recommendations`. */
function recommendations(
  rhythmScore: number | null,
  notes: readonly NoteResult[],
  a: ReportAnalysis,
): string[] {
  const recs: string[] = [];
  const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(0)}`;
  const t = a.pitch_tendency_cents;
  if (t != null && t >= TENDENCY_FLAG_CENTS) {
    recs.push(
      `You tend to play sharp (~${signed(t)}¢ on average). Practise against a drone and aim a touch lower, especially on rising lines.`,
    );
  } else if (t != null && t <= -TENDENCY_FLAG_CENTS) {
    recs.push(
      `You tend to play flat (~${signed(t)}¢ on average). Check your hand frame and lift each finger's pitch slightly.`,
    );
  }
  if (a.steadiness_cents != null && a.steadiness_cents >= STEADY_FLAG_CENTS) {
    recs.push(
      `Your pitch centre wavers within notes (~${a.steadiness_cents.toFixed(0)}¢). Long-tone drills holding a steady centre will tighten this up.`,
    );
  }
  if (a.vibrato_coverage != null && a.vibrato_coverage < 0.34) {
    recs.push(
      "Most sustained notes had little or no vibrato — add a gentle, even vibrato on held notes for a warmer tone.",
    );
  } else if (a.vibrato_extent_cents != null && a.vibrato_extent_cents > 60) {
    recs.push(
      `Your vibrato is quite wide (~${a.vibrato_extent_cents.toFixed(0)}¢ swing). Narrowing it will keep the pitch centre clearer.`,
    );
  }
  if (rhythmScore != null && rhythmScore < 75) {
    const lean = a.timing_tendency_ms ?? null;
    if (lean != null && lean <= -TIMING_LEAN_MS) {
      recs.push(
        `You ran ahead of the beat (~${Math.abs(lean).toFixed(0)} ms early on average). Play it again at the same tempo and listen to the metronome rather than leading it — let each click arrive before you move.`,
      );
    } else if (lean != null && lean >= TIMING_LEAN_MS) {
      recs.push(
        `You sat behind the beat (~${lean.toFixed(0)} ms late on average). Listen to the metronome and start each note ON the click, not just after it.`,
      );
    } else {
      recs.push(
        `Rhythm came in at ${rhythmScore.toFixed(0)}/100 — your notes fell either side of the beat rather than leaning one way. Practise with the metronome and lock each note's start to the click.`,
      );
    }
  }
  const real = notes.filter((r) => r.pitch_name !== "rest");
  const missing = real.filter((r) => r.grade === "missing").length;
  if (missing / Math.max(1, real.length) > 0.15) {
    recs.push(
      `${missing} notes weren't detected — play a bit louder into the mic, or check the take didn't drop notes.`,
    );
  }
  const weak = a.weakest_measures ?? [];
  if (weak.length > 0) {
    const list = weak.map((w) => w.measure).join(", ");
    recs.push(
      weak.length === 1
        ? `Measure ${list} was your least in-tune bar — loop it slowly until it turns green, then bring the tempo back up.`
        : `Measures ${list} were your least in-tune bars — loop each one slowly until it turns green, then bring the tempo back up.`,
    );
  }
  if (recs.length === 0) {
    recs.push("Clean, even take — nicely in tune and steady. Try a faster tempo or a harder piece next.");
  }
  return recs;
}

/**
 * Build the Performance Report for a finished live take, entirely on-device.
 * Returns null when there is nothing to report (no graded note at all).
 */
export function buildLocalReport(input: LocalReportInput): PerformanceReport | null {
  const { timeline, a4, partial } = input;
  const beatOffset = input.beatOffset ?? 0;
  if (input.overall == null) return null;

  // A take stopped early reports only what was reached; the unplayed tail is not
  // "missing", it was never asked for.
  const reached = partial
    ? input.notes.reduce((m, n, i) => (n.grade !== null ? i + 1 : m), 0)
    : input.notes.length;
  const liveNotes = input.notes.slice(0, reached);
  const tlNotes = timeline.notes.slice(0, reached);
  if (liveNotes.length === 0) return null;

  const frames = parseFrames(input.bundle);
  const beatMs = 60_000 / (timeline.bpm || 120);
  const windowS =
    PITCH_WINDOW_SAMPLES / (input.sampleRate ?? bundleSampleRate(input.bundle) ?? DEFAULT_SAMPLE_RATE);

  const base = liveNoteResults(liveNotes, tlNotes, a4, beatOffset);
  const contours: (NoteContour | null)[] = [];
  const notes: NoteResult[] = base.map((r, i) => {
    const tl = tlNotes[i];
    const live = liveNotes[i];
    if (!tl || tl.isRest || r.pitch_name === "rest") {
      contours.push(null);
      return r;
    }
    const contour = frames.length ? contourFor(frames, tl, r.target_hz, beatMs, windowS) : null;
    contours.push(contour);
    const chord = chordNotes(live, tl, a4);
    return {
      ...r,
      measure: measureOf(tl, timeline, beatOffset),
      ...(chord ? { chord_notes: chord } : {}),
      ...(contour ? { metrics: contour.metrics } : {}),
      ...(tl.expressiveBonus ? { expressive_bonus: tl.expressiveBonus } : {}),
    };
  });

  const real = notes.filter((r) => r.pitch_name !== "rest");
  // Heard = at least one of its pitches was measured (either voice of a double stop).
  const heard = real.filter(isHeard);

  // ---- intonation tendency (single notes + chord components) -------------------
  const centsVals: number[] = [];
  for (const r of notes) {
    if (r.chord_notes) {
      for (const p of r.chord_notes) if (p.cents_off != null) centsVals.push(p.cents_off);
    } else if (r.cents_off != null && r.pitch_name !== "rest") centsVals.push(r.cents_off);
  }
  const analysis: ReportAnalysis = {
    detector_engine: "on-device",
    confidence_calibrated: false,
    pitch_tendency_cents: centsVals.length
      ? round(centsVals.reduce((s, c) => s + c, 0) / centsVals.length)
      : null,
    sharp_note_count: centsVals.filter((c) => c > SHARP_FLAT_CENTS).length,
    flat_note_count: centsVals.filter((c) => c < -SHARP_FLAT_CENTS).length,
    timing_tendency_ms: null,
    steadiness_cents: null,
    vibrato_rate_hz: null,
    vibrato_extent_cents: null,
    vibrato_coverage: null,
    dynamic_range_db: null,
    weakest_notes: [],
    weakest_measures: [],
    gesture_counts: null,
    recommendations: [],
  };

  // ---- steadiness, vibrato, dynamics (from the frame log) ----------------------
  const eligible = contours.filter((c): c is NoteContour => !!c && c.vibratoEligible);
  const withVibrato = eligible.filter((c) => c.metrics.vibrato_rate_hz != null);
  const sustainedSteady = eligible
    .map((c) => c.metrics.steadiness_cents)
    .filter((x): x is number => x != null);
  if (sustainedSteady.length) analysis.steadiness_cents = round(median(sustainedSteady));
  else if (input.tone) analysis.steadiness_cents = round(input.tone.steadinessCents);

  const vibratoReliable = eligible.length >= MIN_VIBRATO_NOTES;
  if (vibratoReliable) {
    analysis.vibrato_coverage = round(withVibrato.length / eligible.length, 2);
    if (withVibrato.length >= MIN_VIBRATO_NOTES) {
      analysis.vibrato_rate_hz = round(median(withVibrato.map((c) => c.metrics.vibrato_rate_hz!)), 2);
      analysis.vibrato_extent_cents = round(
        median(withVibrato.map((c) => c.metrics.vibrato_extent_cents!)),
      );
    }
  }
  const louds = contours
    .map((c) => c?.metrics.loudness_db)
    .filter((x): x is number => x != null);
  if (louds.length >= 5) analysis.dynamic_range_db = round(percentile(louds, 90) - percentile(louds, 10));

  // ---- weakest notes ------------------------------------------------------------
  // Ranked, and labelled, by the pitch that makes each note weak: for a double stop
  // that is its worst voice, so a red double stop is listed with the red voice's cents
  // rather than the in-tune one's.
  const rank: Record<string, number> = { red: 0, missing: 1, yellow: 2, green: 3 };
  const weakCents = new Map(
    real.map((r) => {
      const u = weakestUnit(r);
      return [r.index, u ? u.cents : r.cents_off] as const; // null = that pitch was not found
    }),
  );
  analysis.weakest_notes = [...real]
    .sort(
      (x, y) =>
        (rank[x.grade] ?? 4) - (rank[y.grade] ?? 4) ||
        Math.abs(weakCents.get(y.index) ?? 0) - Math.abs(weakCents.get(x.index) ?? 0) ||
        x.index - y.index,
    )
    .filter((r) => r.grade !== "green")
    .slice(0, 5)
    .map((r) => ({
      index: r.index,
      pitch_name: r.pitch_name,
      grade: r.grade,
      cents_off: weakCents.get(r.index) ?? null,
    }));

  // ---- weakest measures (drives the practice plan and the heatmap) --------------
  const byMeasure = new Map<number, NoteResult[]>();
  for (const r of real) {
    if (r.measure == null) continue;
    const list = byMeasure.get(r.measure) ?? [];
    list.push(r);
    byMeasure.set(r.measure, list);
  }
  const measureScores = [...byMeasure.entries()].map(([measure, rs]) => {
    // Mean credit over PITCH UNITS — both voices of a double stop count, a pitch that
    // was not found scores 0, and a voice no microphone could separate is left out.
    // The heatmap uses the same function, so a bar reads the same in both.
    return {
      measure,
      score: round(meanStrictCredit(rs) ?? 0),
      note_count: rs.length,
      beat_start: round(Math.min(...rs.map((r) => r.beat_start ?? 0)), 3),
      beat_end: round(Math.max(...rs.map((r) => (r.beat_start ?? 0) + (r.duration_beats ?? 0))), 3),
    };
  });
  analysis.weakest_measures = measureScores
    .sort((x, y) => x.score - y.score || x.measure - y.measure)
    .filter((d) => d.score < WEAK_MEASURE_SCORE)
    .slice(0, 3);

  // ---- timing tendency ----------------------------------------------------------
  const offs = notes.map((r) => r.timing_ms_off).filter((x): x is number => x != null);
  if (offs.length >= MIN_TIMED_NOTES) {
    analysis.timing_tendency_ms = round(offs.reduce((s, x) => s + x, 0) / offs.length);
  }

  const pitchScore = input.parts?.pitch ?? input.overall;
  const rhythmScore = input.parts?.rhythm ?? null;
  analysis.recommendations = recommendations(rhythmScore, notes, analysis);

  // ---- what was, and was not, measured ------------------------------------------
  const chordNotesAll = notes.filter((r) => r.chord_notes);
  const chordsInPiece = tlNotes.filter((n) => !n.isRest && (n.chordHzs440?.length ?? 0) >= 2).length;
  const voices = chordNotesAll.flatMap((r) => r.chord_notes!);
  const coverage: MeasurementCoverage[] = [
    {
      key: "intonation",
      label: "Intonation",
      status: heard.length > 0 ? "measured" : "unavailable",
      detail:
        heard.length > 0
          ? `${heard.length} of ${real.length} notes heard and graded${
              heard.length < real.length ? ` · ${real.length - heard.length} not detected` : ""
            }`
          : "No note was heard clearly enough to grade.",
    },
    {
      key: "rhythm",
      label: "Rhythm",
      status: rhythmScore != null ? "measured" : "unavailable",
      detail:
        rhythmScore != null
          ? `${offs.length} of ${heard.length} heard notes had a clear start to time`
          : `Only ${offs.length} of ${heard.length} heard notes had a clear start — too few to score rhythm fairly.`,
    },
    {
      key: "tendency",
      label: "Sharp / flat tendency",
      status: centsVals.length >= MIN_TIMED_NOTES ? "measured" : "unavailable",
      detail:
        centsVals.length >= MIN_TIMED_NOTES
          ? `Average of ${centsVals.length} graded pitches`
          : "Too few graded notes for an average to mean anything.",
    },
    {
      key: "measures",
      label: "Weakest measures and heatmap",
      status: byMeasure.size > 0 ? "measured" : "unavailable",
      detail:
        byMeasure.size > 0
          ? `${byMeasure.size} measures scored from their notes' intonation`
          : "No measure numbers for this take.",
    },
  ];
  if (chordsInPiece > 0) {
    const measured = voices.filter((v) => v.cents_off != null).length;
    const assumed = voices.filter((v) => v.assumed).length;
    coverage.push({
      key: "double_stops",
      label: "Double stops",
      status: chordNotesAll.length === 0 ? "unavailable" : assumed > 0 || chordNotesAll.length < chordsInPiece ? "approximate" : "measured",
      detail:
        chordNotesAll.length === 0
          ? `None of the ${chordsInPiece} double stops could be read voice by voice — each was graded as one note.`
          : `${measured} of ${voices.length} voices measured across ${chordNotesAll.length} of ${chordsInPiece} double stops${
              assumed > 0 ? ` · ${assumed} at a unison/octave/twelfth cannot be separated and are assumed` : ""
            }`,
    });
  }
  coverage.push(
    {
      key: "vibrato",
      label: "Vibrato",
      status: !vibratoReliable ? "unavailable" : "approximate",
      detail: !frames.length
        ? "No pitch contour was kept for this take."
        : !vibratoReliable
          ? `Needs at least ${MIN_VIBRATO_NOTES} held notes (0.35 s or longer) with a clean pitch track — this take had ${eligible.length}.`
          : `Looked for on ${eligible.length} held notes, found on ${withVibrato.length}. Rate is reliable; width is an estimate (the browser reads pitch through an 85 ms window).`,
    },
    {
      key: "dynamics",
      label: "Dynamics",
      status: analysis.dynamic_range_db != null ? "approximate" : "unavailable",
      detail:
        analysis.dynamic_range_db != null
          ? "Loudness range across notes, relative to this microphone — not calibrated."
          : "Too few notes with a loudness reading.",
    },
    {
      key: "gestures",
      label: "Slides and scoops into notes",
      status: "unavailable",
      detail: "Not measured in the browser — it needs a finer pitch track than live grading keeps.",
    },
    {
      key: "octave",
      label: "Wrong-octave notes",
      status: "unavailable",
      detail: "Live grading compares pitch class, so a note played an octave out reads as in tune.",
    },
  );

  const warnings: string[] = [];
  if (heard.length / Math.max(1, real.length) < 0.5) {
    warnings.push(
      "Fewer than half of the notes were heard — check the microphone and play closer to it before trusting this report.",
    );
  }

  return {
    source: "device",
    overall_score: round(input.overall),
    pitch_score: round(pitchScore),
    rhythm_score: rhythmScore != null ? round(rhythmScore) : null,
    notes,
    analysis,
    warnings,
    coverage,
    tempo_bpm: timeline.bpm,
    timing_bpm: timeline.bpm,
    // The playback cursor expects "where the count-in starts in the recording".
    audio_offset_ms:
      input.recordingLeadMs != null
        ? Math.round(input.recordingLeadMs - countInBeatsFor(timeline) * beatMs)
        : 0,
  };
}
