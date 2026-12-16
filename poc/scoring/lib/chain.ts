/**
 * The app's own rhythm chain, run offline: frames → detectOnsets → matchOnsetTimings →
 * the rhythm score formula of liveParts. Nothing here re-implements grading; it only
 * calls the modules under src/ and adds bookkeeping (which cue timed each note).
 */
import {
  CUE_DELAY_MS,
  clockCorrectionMs,
  detectOnsets,
  matchOnsetTimings,
  measureClickOffsetMs,
  type Onset,
  type OnsetConfig,
  type OnsetCue,
  type RawFrame,
} from "../../../src/live/onsets.ts";
import { MIN_RHYTHM_COVERAGE } from "../../../src/live/liveMetrics.ts";
import { round1, timingCredit } from "../../../src/scoring/grade.ts";
import { playTimelineFromResponse, type PlayTimeline } from "../../../src/live/timeline.ts";
import { readFileSync } from "node:fs";

export const CUES: OnsetCue[] = ["attack", "pitch", "reattack"];

export function loadTimeline(path: string, title = "piece"): PlayTimeline {
  return playTimelineFromResponse(title, JSON.parse(readFileSync(path, "utf8")));
}

export interface RhythmResult {
  timings: (number | null)[];
  cues: (OnsetCue | null)[];
  /** The rhythm score as liveParts computes it; null when withheld (too few notes timed). */
  rhythm: number | null;
  timed: number;
  playable: number;
  mean: number | null;
  median: number | null;
  clickOffsetMs: number | null;
  clockMs: number;
  onsets: Onset[];
}

const median = (a: number[]): number | null => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
export const mean = (a: number[]): number | null => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
export { median };

export interface RhythmOptions {
  a4?: number;
  /** Count-in length in beats, for the click-clock measurement (frames must include it). */
  countInBeats?: number;
  /** Override the per-cue delays (default: the app's). */
  cueDelay?: Readonly<Record<OnsetCue, number>>;
  /** Force a clock correction instead of measuring the count-in clicks. */
  clockMs?: number;
  /** Onset-detector overrides, for trying a variant without touching the app. */
  onset?: Partial<OnsetConfig>;
  /** Re-time the detected onsets before matching (a variant under evaluation). */
  retime?: (frames: readonly RawFrame[], onsets: Onset[]) => Onset[];
}

export function gradeRhythm(frames: readonly RawFrame[], tl: PlayTimeline, opts: RhythmOptions = {}): RhythmResult {
  const a4 = opts.a4 ?? 440;
  const beatMs = 60000 / tl.bpm;
  const cueDelay = opts.cueDelay ?? CUE_DELAY_MS;
  const detected = detectOnsets(frames, opts.onset ?? {});
  const onsets = opts.retime ? opts.retime(frames, detected) : detected;
  const clickOffsetMs =
    opts.countInBeats != null ? measureClickOffsetMs(frames, opts.countInBeats, beatMs) : null;
  const clockMs = opts.clockMs ?? clockCorrectionMs(clickOffsetMs);
  const timings = matchOnsetTimings(tl, a4, onsets, clockMs, cueDelay);

  // Which cue timed each note: replay the matcher's arithmetic to find the onset.
  const cues: (OnsetCue | null)[] = timings.map(() => null);
  let cursor = 0;
  for (let k = 0; k < tl.notes.length; k++) {
    if (timings[k] == null || tl.notes[k].isRest) continue;
    const startMs = tl.notes[k].beatStart * beatMs;
    for (let j = cursor; j < onsets.length; j++) {
      const off = onsets[j].beat * beatMs - startMs - cueDelay[onsets[j].cue] - clockMs;
      if (Math.round(off) === timings[k]) {
        cues[k] = onsets[j].cue;
        cursor = j; // chord siblings share an onset
        break;
      }
    }
  }

  const playable = tl.notes.map((n, i) => (n.isRest ? -1 : i)).filter((i) => i >= 0);
  const vals = playable.map((i) => timings[i]).filter((t): t is number => t != null);
  const covered = vals.length / Math.max(1, playable.length) >= MIN_RHYTHM_COVERAGE;
  const rhythm = vals.length && covered ? round1(vals.reduce((s, t) => s + timingCredit(t), 0) / vals.length) : null;
  return {
    timings, cues, rhythm, timed: vals.length, playable: playable.length,
    mean: mean(vals), median: median(vals), clickOffsetMs, clockMs, onsets,
  };
}

/** Mean residual (timing − true offset) per cue. */
export function perCue(r: RhythmResult, trueOffsetMs = 0): Record<OnsetCue, { n: number; mean: number | null }> {
  const out = {} as Record<OnsetCue, { n: number; mean: number | null }>;
  for (const c of CUES) {
    const v = r.timings.filter((t, i): t is number => t != null && r.cues[i] === c).map((t) => t - trueOffsetMs);
    out[c] = { n: v.length, mean: mean(v) };
  }
  return out;
}

/** The rhythm score a take DESERVES when every note is exactly `offsetMs` off the click. */
export function idealRhythm(offsetMs: number): number {
  return round1(timingCredit(offsetMs));
}
