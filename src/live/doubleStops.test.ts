/**
 * Double-stop scoring — regression tests.
 *
 * The defect these pin down: a double stop kept its weakest voice's GRADE but was
 * scored on its first voice's CENTS, so the upper voice could be 0, 40 or 80 cents out
 * and the pitch score, the bar's heatmap cell, the weakest-bars list and the advice all
 * stayed exactly the same while the note itself turned red.
 *
 * Voice readings are written the way the app measures them (chordVoiceCents): the lower
 * voice as drift from concert pitch, an upper voice as error in the interval against
 * its just size.
 */
import { describe, expect, it } from "vitest";
import { analyzeChord } from "./chordReader.ts";
import {
  gradeChordVoices,
  liveParts,
  livePitchUnits,
  type LiveNoteState,
} from "./liveScoring.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";
import { buildLocalReport } from "../report/localReport.ts";
import {
  centsCredit,
  chordVoiceCents,
  DEFAULT_BANDS,
  justIntervalCents,
  overallScore,
  round1,
} from "../scoring/grade.ts";
import { measureHeat } from "../scoring/heatmap.ts";

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const tlNote = (name: string, beat: number, midis: number[]): TimelineNote =>
  ({
    name,
    display: name,
    beatStart: beat,
    durationBeats: 4,
    isRest: false,
    targetHz440: hz(midis[0]),
    ...(midis.length > 1 ? { chordHzs440: midis.map(hz) } : {}),
  }) as TimelineNote;

/** Bars 1-2 single notes; bars 3-5 a sixth, a third and a fifth; bar 6 an octave. */
const NOTES: TimelineNote[] = [
  tlNote("D4", 0, [62]),
  tlNote("A4", 4, [69]),
  tlNote("D4+B4", 8, [62, 71]),
  tlNote("G4+B4", 12, [67, 71]),
  tlNote("D4+A4", 16, [62, 69]),
  tlNote("D4+D5", 20, [62, 74]),
];
const TL = { title: "t", bpm: 60, beatsPerMeasure: 4, notes: NOTES } as unknown as PlayTimeline;
const OCTAVE = 5;

type Voices = (number | null)[];
/** A take in which every single note is dead in tune and each double stop reads `v(i)`.
 *  The octave's upper voice is never readable, as in the app. */
function take(v: (i: number) => Voices, timingMs: number | null = 0): LiveNoteState[] {
  return NOTES.map((n, i): LiveNoteState => {
    const base: LiveNoteState = { note: n.display, isRest: false, grade: "green", cents: 0, extentCents: 0, timingMs };
    if (!n.chordHzs440) return base;
    const voices = i === OCTAVE ? [v(i)[0], null] : v(i);
    const g = gradeChordVoices(voices, n, 440, false, DEFAULT_BANDS);
    return g ? { ...base, grade: g.grade, cents: g.cents ?? base.cents, voices: g.voices } : base;
  });
}
const score = (v: (i: number) => Voices) => liveParts(take(v), TL, 440, false);
const report = (notes: LiveNoteState[]) => {
  const parts = liveParts(notes, TL, 440, false);
  return buildLocalReport({ notes, parts, overall: parts.overall, tone: null, a4: 440, partial: false, timeline: TL })!;
};

describe("double stops: both voices are scored", () => {
  it("an accurate double stop scores full marks", () => {
    const p = score(() => [0, 0]);
    expect(p.pitch).toBe(100);
    expect(p.completeness).toBe(1);
    expect(p.overall).toBe(100);
    expect(take(() => [0, 0]).every((n) => n.grade === "green")).toBe(true);
  });

  it("the upper voice moves the pitch score (it used to be ignored)", () => {
    const at = (c: number) => score(() => [0, c]).pitch;
    expect(at(0)).toBe(100);
    expect(at(40)).toBeLessThan(at(0));
    expect(at(80)).toBeLessThan(at(40));
    expect(at(20)).toBeGreaterThan(at(40));
    // …by the same amount sharp or flat.
    for (const c of [20, 40, 80]) expect(at(-c)).toBe(at(c));
  });

  it("the lower voice moves the pitch score, sharp or flat", () => {
    const at = (c: number) => score(() => [c, 0]).pitch;
    expect(at(40)).toBeLessThan(at(0));
    expect(at(80)).toBeLessThan(at(40));
    for (const c of [20, 40, 80]) expect(at(-c)).toBe(at(c));
  });

  it("neither voice decides the result on its own", () => {
    const lowerOnly = score(() => [40, 0]).pitch;
    const upperOnly = score(() => [0, 40]).pitch;
    const both = score(() => [40, 40]).pitch;
    expect(both).toBeLessThan(lowerOnly);
    expect(both).toBeLessThan(upperOnly);
  });

  it("the pitch score is the mean credit over every measured pitch", () => {
    // 2 single notes at 0¢, three double stops reading [10, 30], and the octave's one
    // readable voice at 10¢ → 9 measured pitches.
    const p = score(() => [10, 30]);
    const credits = [100, 100, ...[0, 1, 2].flatMap(() => [centsCredit(10), centsCredit(30)]), centsCredit(10)];
    expect(p.pitch).toBe(round1(credits.reduce((s, c) => s + c, 0) / credits.length));
    expect(p.completeness).toBe(1);
  });

  it("each voice's credit uses the same reading as its colour", () => {
    const n = take(() => [12, -38])[2];
    const units = livePitchUnits(n, NOTES[2], 440, false);
    expect(units.map((u) => u.cents)).toEqual([12, -38]);
    expect(units[0].credit).toBeCloseTo(centsCredit(12), 6);
    expect(units[1].credit).toBeCloseTo(centsCredit(-38), 6);
    expect(n.voices!.map((v) => v.grade)).toEqual(["green", "red"]); // drift band is looser
    expect(n.grade).toBe("red"); // the note wears its weakest voice
  });
});

describe("double stops: a voice that is missing, and one that cannot be measured", () => {
  it("a voice that never sounds costs completeness, not pitch", () => {
    const p = score(() => [0, null]);
    // 9 pitches could be measured; the three upper voices were not there.
    expect(p.completeness).toBeCloseTo(6 / 9, 6);
    expect(p.pitch).toBe(100);
    expect(p.overall).toBe(overallScore(100, 100, 6 / 9));
    expect(take(() => [0, null])[2].grade).toBe("missing");
  });

  it("it makes no difference which voice is the missing one", () => {
    const p = score((i) => (i === OCTAVE ? [0, null] : [null, 0]));
    expect(p.completeness).toBeCloseTo(6 / 9, 6);
    expect(p.pitch).toBe(100);
  });

  it("a voice hidden under the lower voice's harmonic is neither credited nor penalised", () => {
    const notes = take(() => [0, 0]);
    expect(notes[OCTAVE].voices![1]).toEqual({ grade: "missing", cents: null });
    expect(notes[OCTAVE].grade).toBe("green"); // not the player's fault
    expect(livePitchUnits(notes[OCTAVE], NOTES[OCTAVE], 440, false)).toHaveLength(1);
    const p = liveParts(notes, TL, 440, false);
    expect(p.completeness).toBe(1);
    expect(p.pitch).toBe(100);
  });

  it("an octave is still marked on the voice that can be read", () => {
    const flatOctave = (i: number): Voices => (i === OCTAVE ? [-40, null] : [0, 0]);
    expect(score(flatOctave).pitch).toBeLessThan(100);
    expect(score(flatOctave).completeness).toBe(1);
  });

  it("a double stop the reader never resolved falls back to its single reading", () => {
    const n: LiveNoteState = { note: "D4+B4", isRest: false, grade: "yellow", cents: 20, extentCents: 0 };
    expect(livePitchUnits(n, NOTES[2], 440, false)).toEqual([{ cents: 20, credit: centsCredit(20, hz(62)) }]);
  });

  it("rhythm coverage is counted in notes heard, not in voices", () => {
    // Every note timed, three voices missing: the rhythm score must still be given.
    const p = liveParts(take(() => [0, null], 10), TL, 440, false);
    expect(p.rhythm).toBe(100);
  });
});

describe("single notes are scored exactly as before", () => {
  it("matches the per-note formula on a piece without double stops", () => {
    const notes: TimelineNote[] = Array.from({ length: 40 }, (_, i) => tlNote(`n${i}`, i, [55 + (i % 24)]));
    const tl = { title: "s", bpm: 90, beatsPerMeasure: 4, notes } as unknown as PlayTimeline;
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (const expressive of [false, true]) {
      const live: LiveNoteState[] = notes.map((n, i) => {
        const heard = rnd() > 0.15;
        const cents = heard ? Math.round((rnd() * 160 - 80) * 10) / 10 : null;
        return {
          note: n.display, isRest: false, grade: heard ? "green" : "missing", cents, extentCents: 0,
          timingMs: heard && i % 3 ? Math.round(rnd() * 300 - 150) : null,
        };
      });
      const heard = live.map((n, i) => ({ n, i })).filter(({ n }) => n.cents != null);
      const pitch = round1(
        heard.reduce((s, { n, i }) => s + centsCredit(n.cents!, notes[i].targetHz440!, expressive, 0), 0) / heard.length,
      );
      const p = liveParts(live, tl, 440, expressive);
      expect(p.pitch).toBe(pitch);
      expect(p.completeness).toBe(heard.length / notes.length);
      expect(p.overall).toBe(overallScore(pitch, p.rhythm, heard.length / notes.length));
    }
  });
});

describe("the report agrees with the score", () => {
  it("a red double stop lowers its bar, lists it as weak, and says so in the advice", () => {
    const notes = take((i) => (i === 2 ? [0, 40] : [0, 0]));
    const r = report(notes);
    const cells = measureHeat(r.notes);
    expect(notes[2].grade).toBe("red");
    expect(cells[2].credit).toBe(67); // (100 + 33.3) / 2
    expect(cells.filter((_, i) => i !== 2).every((c) => c.credit === 100)).toBe(true);
    expect(r.analysis!.weakest_measures!.map((w) => w.measure)).toEqual([3]);
    expect(r.analysis!.weakest_measures![0].score).toBeCloseTo(66.7, 1);
    expect(r.analysis!.recommendations.join(" ")).toMatch(/Measure 3 was your least in-tune bar/);
    expect(r.analysis!.recommendations.join(" ")).not.toMatch(/Clean, even take/);
    expect(r.pitch_score).toBe(liveParts(notes, TL, 440, false).pitch);
    expect(r.pitch_score).toBeLessThan(100);
  });

  it("the weakest-notes line shows the cents of the voice that is out", () => {
    const r = report(take((i) => (i === 2 ? [3, -42] : [0, 0])));
    expect(r.analysis!.weakest_notes).toEqual([{ index: 2, pitch_name: "D4+B4", grade: "red", cents_off: -42 }]);
  });

  it("the heatmap and the weakest-bars list give a bar the same credit", () => {
    const r = report(take((i) => [i * 4, 50 - i * 9]));
    const cells = new Map(measureHeat(r.notes).map((c) => [c.measure, c.credit]));
    for (const w of r.analysis!.weakest_measures!) expect(cells.get(w.measure)).toBe(Math.round(w.score));
  });

  it("an in-tune take with an unreadable octave still reads as clean", () => {
    const r = report(take(() => [0, 0]));
    expect(r.analysis!.weakest_measures).toEqual([]);
    expect(r.analysis!.weakest_notes).toEqual([]);
    expect(r.notes[OCTAVE].chord_notes![1].assumed).toBe(true);
    expect(measureHeat(r.notes).every((c) => c.credit === 100)).toBe(true);
  });

  it("a missing voice shows in the bar and is not given a cents figure", () => {
    const r = report(take((i) => (i === 3 ? [0, null] : [0, 0])));
    expect(measureHeat(r.notes)[3].credit).toBe(50);
    expect(r.analysis!.weakest_notes).toEqual([{ index: 3, pitch_name: "G4+B4", grade: "missing", cents_off: null }]);
  });

  it("reports an upper voice's pitch where it actually sounded", () => {
    // Lower voice dead on; the sixth 40¢ wide of JUST — which is 24¢ sharp of equal temperament.
    const r = report(take((i) => (i === 2 ? [0, 40] : [0, 0])));
    const upper = r.notes[2].chord_notes![1];
    const sounded = hz(62) * Math.pow(2, (justIntervalCents(9) + 40) / 1200);
    expect(upper.detected_hz).toBeCloseTo(sounded, 0);
    expect(upper.cents_off).toBe(40);
  });
});

describe("from sound to score", () => {
  /** A double stop as two harmonic tones in one analysis window. */
  function window(lowHz: number, highHz: number, sr = 48000, n = 4096): Float32Array {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      for (let h = 1; h <= 5; h++) {
        x[i] += (0.2 / h) * Math.sin((2 * Math.PI * h * lowHz * i) / sr);
        x[i] += (0.2 / h) * Math.sin((2 * Math.PI * h * highHz * i) / sr + 0.7);
      }
    }
    return x;
  }
  const note = NOTES[2]; // D4 + B4, a major sixth
  const targets = note.chordHzs440!;
  const pure = targets[0] * Math.pow(2, justIntervalCents(9) / 1200);
  const read = (upperCents: number, lowerCents = 0) => {
    const low = targets[0] * Math.pow(2, lowerCents / 1200);
    const high = pure * Math.pow(2, (lowerCents + upperCents) / 1200);
    const cents = chordVoiceCents(analyzeChord(window(low, high), 48000, targets), targets);
    const g = gradeChordVoices(cents, note, 440, false, DEFAULT_BANDS)!;
    const n: LiveNoteState = { note: note.display, isRest: false, grade: g.grade, cents: g.cents, voices: g.voices, extentCents: 0 };
    const units = livePitchUnits(n, note, 440, false);
    return { cents, grade: g.grade, credit: units.reduce((s, u) => s + (u.credit ?? 0), 0) / units.length };
  };

  it("a sharp upper voice is heard, coloured and marked down", () => {
    const pureStop = read(0);
    const sharp = read(40);
    expect(Math.abs(pureStop.cents[1]!)).toBeLessThan(2);
    expect(Math.abs(sharp.cents[0]!)).toBeLessThan(2);
    expect(sharp.cents[1]!).toBeGreaterThan(35);
    expect(sharp.cents[1]!).toBeLessThan(45);
    expect(pureStop.grade).toBe("green");
    expect(sharp.grade).toBe("red");
    expect(pureStop.credit).toBeGreaterThan(97);
    expect(sharp.credit).toBeLessThan(70);
    expect(read(-40).credit).toBeLessThan(70);
  });

  it("a pair that is pure but sits sharp is marked on its drift alone", () => {
    const drifted = read(0, 30);
    expect(Math.abs(drifted.cents[0]! - 30)).toBeLessThan(2);
    expect(Math.abs(drifted.cents[1]!)).toBeLessThan(3);
    expect(Math.abs(drifted.credit - (centsCredit(30) + 100) / 2)).toBeLessThan(3);
  });
});
