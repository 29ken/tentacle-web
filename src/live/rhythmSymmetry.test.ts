/**
 * Rhythm scoring is symmetric: a note a given distance EARLY must cost exactly what the
 * same distance LATE costs. A benchmark once suggested otherwise (40 ms late out-scored
 * "on the click"); the cause was where that benchmark placed the click, not the scoring
 * — see poc/findings/SCORING.md. These tests hold the property itself.
 */
import { describe, expect, it } from "vitest";
import { CUE_DELAY_MS, matchOnsetTimings, type Onset, type OnsetCue } from "./onsets.ts";
import { liveParts, type LiveNoteState } from "./liveScoring.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";
import { timingCredit, TIMING_BAD_MS, TIMING_GOOD_MS } from "../scoring/grade.ts";

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const SCALE = [62, 64, 66, 67, 69, 71, 73, 74, 73, 71, 69, 67, 66, 64, 62];
function timeline(bpm: number, beats: number): PlayTimeline {
  const notes = SCALE.map(
    (m, i) =>
      ({ name: `n${i}`, display: `n${i}`, beatStart: i * beats, durationBeats: beats, isRest: false, targetHz440: hz(m) }) as TimelineNote,
  );
  return { title: "scale", bpm, beatsPerMeasure: 4, notes } as unknown as PlayTimeline;
}

/** Onsets exactly where a player `offsetMs` off the click would put them, as the given
 *  cue would report them (each cue fires its own known distance from the true start). */
function onsetsAt(tl: PlayTimeline, offsetMs: number, cue: OnsetCue): Onset[] {
  const beatMs = 60000 / tl.bpm;
  return tl.notes.map((n, i) => ({
    beat: (n.beatStart * beatMs + offsetMs + CUE_DELAY_MS[cue]) / beatMs,
    hz: hz(SCALE[i]),
    cue,
  }));
}

describe("timing credit", () => {
  it("is the same early as late, at every distance", () => {
    for (let t = 0; t <= 400; t += 5) expect(timingCredit(-t)).toBe(timingCredit(t));
  });

  it("is full inside ±50 ms, gone by ±250 ms, and falls in a straight line between", () => {
    expect(timingCredit(TIMING_GOOD_MS)).toBe(100);
    expect(timingCredit(-TIMING_GOOD_MS)).toBe(100);
    expect(timingCredit(150)).toBe(50);
    expect(timingCredit(-150)).toBe(50);
    expect(timingCredit(TIMING_BAD_MS)).toBe(0);
    expect(timingCredit(-TIMING_BAD_MS)).toBe(0);
  });
});

describe("the onset matcher", () => {
  const cases: [number, number][] = [
    [40, 1], [60, 1], [60, 0.5], [90, 1], [120, 1], [120, 0.5], [160, 1],
  ];
  it.each(cases)("recovers early and late offsets alike at %i bpm, %f-beat notes", (bpm, beats) => {
    const tl = timeline(bpm, beats);
    // An offset beyond half the gap between notes cannot be told from the neighbouring
    // note arriving the other way, so the property is tested inside that limit.
    const limit = Math.min(150, Math.floor((0.45 * beats * 60000) / bpm / 10) * 10);
    for (const cue of ["attack", "pitch", "reattack"] as OnsetCue[]) {
      for (let offset = -limit; offset <= limit; offset += 10) {
        const timings = matchOnsetTimings(tl, 440, onsetsAt(tl, offset, cue), 0);
        expect(timings.map((t) => (t == null ? t : t + 0)), `${cue} ${offset} ms`).toEqual(tl.notes.map(() => offset));
      }
    }
  });

  it("takes a measured clock error off every note, in either direction", () => {
    const tl = timeline(80, 1);
    for (const clock of [-60, 25, 90]) {
      const timings = matchOnsetTimings(tl, 440, onsetsAt(tl, 30 + clock, "pitch"), clock);
      expect(timings).toEqual(tl.notes.map(() => 30));
    }
  });
});

describe("the rhythm score", () => {
  const tl = timeline(80, 1);
  const rhythmAt = (offset: number) => {
    const timings = matchOnsetTimings(tl, 440, onsetsAt(tl, offset, "pitch"), 0);
    const notes: LiveNoteState[] = tl.notes.map((n, i) => ({
      note: n.display, isRest: false, grade: "green", cents: 0, extentCents: 0, timingMs: timings[i],
    }));
    return liveParts(notes, tl, 440, false).rhythm;
  };

  it("gives the same score the same distance either side of the click", () => {
    for (let offset = 0; offset <= 150; offset += 10) expect(rhythmAt(-offset)).toBe(rhythmAt(offset));
  });

  it("is what the credit curve says a take that far off deserves", () => {
    expect(rhythmAt(0)).toBe(100);
    expect(rhythmAt(40)).toBe(100);
    expect(rhythmAt(-40)).toBe(100);
    expect(rhythmAt(80)).toBe(85);
    expect(rhythmAt(-80)).toBe(85);
    expect(rhythmAt(-150)).toBe(50);
  });
});
