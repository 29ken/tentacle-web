import { describe, expect, it } from "vitest";
import type { NoteResult } from "../api/client.ts";
import { measureHeat } from "./heatmap.ts";
import { isHeard, meanStrictCredit, reportPitchUnits, strictCredit, weakestUnit } from "./pitchUnits.ts";

const note = (over: Partial<NoteResult>): NoteResult => ({
  index: 0,
  pitch_name: "A4",
  target_hz: 440,
  detected_hz: 440,
  cents_off: 0,
  grade: "green",
  timing_ms_off: null,
  measure: 1,
  ...over,
});
const stop = (lower: number | null, upper: number | null, extra: Partial<NoteResult> = {}): NoteResult =>
  note({
    pitch_name: "D4+B4",
    cents_off: lower,
    chord_notes: [
      { pitch_name: "D4", target_hz: 293.7, detected_hz: lower == null ? null : 293.7, cents_off: lower, grade: lower == null ? "missing" : "green" },
      { pitch_name: "B4", target_hz: 493.9, detected_hz: upper == null ? null : 493.9, cents_off: upper, grade: upper == null ? "missing" : Math.abs(upper) > 35 ? "red" : "green" },
    ],
    ...extra,
  });

describe("pitch units", () => {
  it("a single note is one unit; a rest is none", () => {
    expect(reportPitchUnits(note({ cents_off: 12 }))).toEqual([{ name: "A4", cents: 12, grade: "green" }]);
    expect(reportPitchUnits(note({ pitch_name: "rest" }))).toEqual([]);
  });

  it("a double stop is one unit per voice", () => {
    expect(reportPitchUnits(stop(2, 41)).map((u) => u.cents)).toEqual([2, 41]);
  });

  it("a voice that was not found is a unit with no reading", () => {
    expect(reportPitchUnits(stop(0, null)).map((u) => u.cents)).toEqual([0, null]);
    expect(isHeard(stop(0, null))).toBe(true);
    expect(isHeard(stop(null, null))).toBe(false);
  });

  it("a voice that could not be measured is not a unit", () => {
    const octave = note({
      pitch_name: "D4+D5",
      chord_notes: [
        { pitch_name: "D4", target_hz: 293.7, detected_hz: 293.7, cents_off: -20, grade: "green" },
        { pitch_name: "D5", target_hz: 587.3, detected_hz: null, cents_off: null, grade: "green", assumed: true },
      ],
    });
    expect(reportPitchUnits(octave).map((u) => u.name)).toEqual(["D4"]);
    expect(meanStrictCredit([octave])).toBeCloseTo(strictCredit(-20), 6);
  });

  it("strict credit: full at 0, none at 60 and beyond, none when not found", () => {
    expect(strictCredit(0)).toBe(100);
    expect(strictCredit(-30)).toBe(50);
    expect(strictCredit(60)).toBe(0);
    expect(strictCredit(200)).toBe(0);
    expect(strictCredit(null)).toBe(0);
  });

  it("the weakest unit is the worst-graded, then the furthest out", () => {
    expect(weakestUnit(stop(5, -44))!.name).toBe("B4");
    expect(weakestUnit(stop(0, null))!.cents).toBeNull();
    expect(weakestUnit(note({ cents_off: 9 }))!.cents).toBe(9);
  });
});

describe("heatmap", () => {
  it("a bar of single notes is averaged per note, as before", () => {
    const cells = measureHeat([
      note({ measure: 1, cents_off: 0 }), note({ measure: 1, cents_off: 30 }),
      note({ measure: 2, cents_off: null, grade: "missing" }), note({ measure: 2, cents_off: 0 }),
      note({ measure: 3 }), note({ measure: 4 }),
    ]);
    expect(cells.map((c) => c.credit)).toEqual([75, 50, 100, 100]);
  });

  it("both voices of a double stop colour its bar", () => {
    const cells = measureHeat([stop(0, 40, { measure: 1 }), stop(0, 0, { measure: 2 }), note({ measure: 3 }), note({ measure: 4 })]);
    expect(cells[0].credit).toBe(67);
    expect(cells[1].credit).toBe(100);
  });
});
