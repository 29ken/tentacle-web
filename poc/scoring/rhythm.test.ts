/**
 * Rhythm — end-to-end regression tests over sound and over real frame logs.
 *
 *  - Synthetic takes (exact onsets) through the app's whole chain: about the point where
 *    the engine itself puts the click, a take 40 ms early scores what one 40 ms late does.
 *  - The eight phone frame logs (real violin, the count-in clicks as the clock) keep the
 *    scores they were validated at. Skipped when the logs are not on this machine.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { RawFrame } from "../../src/live/onsets.ts";
import type { PlayTimeline } from "../../src/live/timeline.ts";
import { gradeRhythm } from "./lib/chain.ts";
import { framesFromSamples } from "./lib/pipeline.ts";
import { ARTICULATIONS, synthTake } from "./lib/synth.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
const SCALE = [62, 64, 66, 67, 69, 71, 73, 74, 73, 71, 69, 67, 66, 64, 62];

describe("synthetic takes with exactly known onsets", () => {
  const sr = 48000;
  const lead = 2000;
  const bpm = 90;
  const beatMs = 60000 / bpm;
  const tl = {
    title: "scale", bpm, beatsPerMeasure: 4,
    notes: SCALE.map((m, i) => ({ name: `n${i}`, display: `n${i}`, beatStart: i, durationBeats: 1, isRest: false, targetHz440: hz(m) })),
  } as unknown as PlayTimeline;
  const notes = SCALE.map((m, i) => ({ startMs: i * beatMs, durMs: beatMs, hz: hz(m) }));

  for (const name of ["legato, soft change", "detached, quick attack"]) {
    it(`${name}: early and late score alike about the engine's own centre`, () => {
      const art = ARTICULATIONS.find((a) => a.name === name)!;
      const frames = framesFromSamples(synthTake(notes, art, sr, lead), sr);
      const at = (offsetMs: number) =>
        gradeRhythm(frames.map((f): RawFrame => ({ ...f, beat: (f.beat - lead + offsetMs) / beatMs })), tl);
      const centre = -at(0).median!; // shifting the take by this puts the engine's median on the click
      expect(Math.abs(centre)).toBeLessThan(80);
      for (const d of [40, 80, 120]) {
        const early = at(centre - d).rhythm!;
        const late = at(centre + d).rhythm!;
        // One analysis hop is 21 ms, and on the slope of the credit curve that is worth
        // up to ~5 points — the resolution limit, not a lean to one side.
        expect(Math.abs(early - late), `±${d} ms: ${early} vs ${late}`).toBeLessThan(6.5);
      }
      expect(at(centre).rhythm!).toBeGreaterThan(97);
      expect(at(centre + 120).rhythm!).toBeLessThan(at(centre + 40).rhythm!);
      expect(at(centre - 120).rhythm!).toBeLessThan(at(centre - 40).rhythm!);
    }, 60_000);
  }
});

describe("phone frame logs (real violin, click-referenced)", () => {
  const dir = resolve(HERE, "bundles");
  // The scores these takes were validated at (eval/rhythm in the original app).
  const expected: Record<string, number | null> = {
    ontime: 94.5, staccato: 100, staccato2: 100, repeated: 70.8, rests: 78.7, late: 14.2, rush: 10.9, soft: null,
  };
  for (const [name, want] of Object.entries(expected)) {
    const file = resolve(dir, `${name}.json`);
    it.skipIf(!existsSync(file))(`${name} still scores ${want ?? "— (withheld)"}`, () => {
      const b = JSON.parse(readFileSync(file, "utf8"));
      const tl = { title: b.title, bpm: b.bpm, beatsPerMeasure: b.beatsPerMeasure, notes: b.timeline } as unknown as PlayTimeline;
      const frames: RawFrame[] = b.frames.map((x: number[]) => ({ beat: x[0], hz: x[1], clarity: x[2], rms: x[3], voiced: !!x[4] }));
      const r = gradeRhythm(frames, tl, { a4: b.a4 ?? 440, countInBeats: b.beatsPerMeasure ?? 4 });
      if (want == null) expect(r.rhythm).toBeNull();
      else expect(r.rhythm).toBeCloseTo(want, 1);
    });
  }

  it.skipIf(!existsSync(resolve(dir, "staccato2.json")))("a real on-the-click take loses the same either side", () => {
    const b = JSON.parse(readFileSync(resolve(dir, "staccato2.json"), "utf8"));
    const tl = { title: b.title, bpm: b.bpm, beatsPerMeasure: b.beatsPerMeasure, notes: b.timeline } as unknown as PlayTimeline;
    const beatMs = 60000 / b.bpm;
    const frames: RawFrame[] = b.frames.map((x: number[]) => ({ beat: x[0], hz: x[1], clarity: x[2], rms: x[3], voiced: !!x[4] }));
    // Move what the PLAYER did; leave the count-in clicks where the app put them.
    const at = (offsetMs: number) =>
      gradeRhythm(frames.map((f) => (f.beat > -0.3 ? { ...f, beat: f.beat + offsetMs / beatMs } : f)), tl, {
        a4: b.a4 ?? 440, countInBeats: b.beatsPerMeasure ?? 4,
      }).rhythm!;
    expect(at(0)).toBe(100);
    expect(Math.abs(at(-80) - at(80))).toBeLessThan(2);
    expect(Math.abs(at(-80) - 85)).toBeLessThan(2); // what 80 ms off deserves
  });
});
