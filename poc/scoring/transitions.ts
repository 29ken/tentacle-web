/**
 * What a legato note change looks like to the detector, in each data set: how many
 * analysis hops pass between the last frame that still reads the OLD pitch and the
 * first that reads the NEW one, and how far the level dips across the change.
 *
 *   node poc/scoring/run.mjs transitions.ts
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { detectOnsets, type RawFrame } from "../../src/live/onsets.ts";
import { decodeAudio, framesFromSamples } from "./lib/pipeline.ts";
import { mean, median } from "./lib/chain.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const r1 = (v: number | null) => (v == null ? "—" : (Math.round(v * 10) / 10).toFixed(1));
const cents = (a: number, b: number) => Math.abs(1200 * Math.log2(a / b));

function describe(name: string, frames: RawFrame[], hopMs: number) {
  const onsets = detectOnsets(frames);
  const gaps: number[] = [];
  const dips: number[] = [];
  const clar: number[] = [];
  for (const o of onsets) {
    if (o.cue !== "pitch") continue;
    const i = frames.findIndex((f) => f.beat === o.beat);
    if (i < 3 || !(o.hz > 0)) continue;
    // Walk back to the last voiced frame that still reads another pitch.
    let j = i - 1;
    while (j >= 0 && i - j < 14 && !(frames[j].voiced && frames[j].hz > 0 && cents(frames[j].hz, o.hz) >= 60)) j--;
    if (j < 0 || i - j >= 14) continue;
    gaps.push((i - j) * hopMs);
    const around = frames.slice(Math.max(0, j - 4), Math.min(frames.length, i + 8)).map((f) => f.rms);
    const inside = frames.slice(j, i + 1).map((f) => f.rms);
    dips.push(Math.min(...inside) / Math.max(...around));
    clar.push(Math.min(...frames.slice(j, i + 1).map((f) => f.clarity)));
  }
  const cues = { attack: 0, pitch: 0, reattack: 0 } as Record<string, number>;
  for (const o of onsets) cues[o.cue]++;
  console.log(
    `${name.padEnd(34)} onsets a/p/r ${cues.attack}/${cues.pitch}/${cues.reattack} · old→new pitch gap: median ${r1(median(gaps))} ms, mean ${r1(mean(gaps))} ` +
      `(n=${gaps.length}) · level across the change: ${r1(100 * (median(dips) ?? 0))}% of the surrounding peak · lowest clarity ${r1(median(clar))}`,
  );
}

const dir = resolve(ROOT, "poc/scoring/bundles");
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
  const b = JSON.parse(readFileSync(resolve(dir, f), "utf8"));
  const frames: RawFrame[] = b.frames.map((x: number[]) => ({ beat: x[0], hz: x[1], clarity: x[2], rms: x[3], voiced: !!x[4] }));
  const hopMs = (1024 / 48000) * 1000;
  describe(`phone frame-log · ${basename(f, ".json")}`, frames, hopMs);
}
for (const name of ["minuet", "val_int_clean", "val_int_sharp3", "val_notes_wrong", "val_rhythm_steady", "val_vib_normal"]) {
  const p = resolve(ROOT, `poc/audio/${name}.wav`);
  if (!existsSync(p)) continue;
  const frames = framesFromSamples(decodeAudio(p, 48000), 48000).map((f) => ({ ...f, beat: f.beat }));
  describe(`recording · ${name}`, frames, (1024 / 48000) * 1000);
}
