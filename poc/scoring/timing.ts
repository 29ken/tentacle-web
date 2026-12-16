/**
 * Rhythm-timing experiments (offline, the app's own code — see lib/chain.ts).
 *
 *   node poc/scoring/run.mjs timing.ts synth   [--quick]   exact-truth synthetic takes, −150…+150 ms
 *   node poc/scoring/run.mjs timing.ts real                real violin recordings, −150…+150 ms
 *   node poc/scoring/run.mjs timing.ts bundles             phone frame logs with their count-in clicks
 *
 * Results are printed and written to poc/findings/scoring/.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { targetHzFor, type PlayTimeline } from "../../src/live/timeline.ts";
import type { RawFrame } from "../../src/live/onsets.ts";
import { decodeAudio, framesFromSamples } from "./lib/pipeline.ts";
import { ARTICULATIONS, synthTake, type SynthNote } from "./lib/synth.ts";
import { CUES, gradeRhythm, idealRhythm, loadTimeline, mean, perCue } from "./lib/chain.ts";
import { retimeAttacks } from "./lib/attackLevel.ts";

// The bundle runs from poc/scoring/.build/, three levels below the repo root.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = resolve(ROOT, "poc/findings/scoring");
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);

/** `--variant attack-level`: the evaluated, not-adopted attack timing (lib/attackLevel.ts). */
const VARIANT = args.includes("--variant") ? args[args.indexOf("--variant") + 1] : "";
const retime = VARIANT === "attack-level" ? retimeAttacks : undefined;

export const OFFSETS = Array.from({ length: 31 }, (_, i) => -150 + i * 10);
const r1 = (v: number | null | undefined) => (v == null ? "—" : (Math.round(v * 10) / 10).toFixed(1));

function synthNotes(tl: PlayTimeline, a4 = 440): SynthNote[] {
  const beatMs = 60000 / tl.bpm;
  const out: SynthNote[] = [];
  let last = -1;
  for (const n of tl.notes) {
    if (n.isRest || Math.abs(n.beatStart - last) < 1e-6) continue; // one voice per start
    last = n.beatStart;
    out.push({ startMs: n.beatStart * beatMs, durMs: n.durationBeats * beatMs, hz: targetHzFor(n, a4) });
  }
  return out;
}

/**
 * Grade one audio buffer as if the player had been `offsetMs` late (+) or early (−).
 * `zeroMs` is where the player's beat one sits in the buffer. The analysis grid is also
 * slid by the sub-hop part of the offset, so every offset meets the 21 ms hop at a
 * different phase — exactly as a real shift would.
 */
function gradeAt(samples: Float32Array, sr: number, tl: PlayTimeline, zeroMs: number, offsetMs: number, a4 = 440) {
  const hop = 1024;
  const k = ((Math.round((offsetMs * sr) / 1000) % hop) + hop) % hop;
  const frames = framesFromSamples(samples.subarray(k), sr);
  const beatMs = 60000 / tl.bpm;
  const t0 = zeroMs - offsetMs; // the click's beat one, on the buffer's clock
  const stamped: RawFrame[] = frames.map((f) => ({ ...f, beat: (f.beat + (k / sr) * 1000 - t0) / beatMs }));
  return gradeRhythm(stamped, tl, { a4, retime });
}

interface SweepRow {
  offset: number;
  rhythm: number | null;
  ideal: number;
  mean: number | null;
  median: number | null;
  timed: number;
  playable: number;
  cue: Record<string, { n: number; mean: number | null }>;
}

function sweep(samples: Float32Array, sr: number, tl: PlayTimeline, zeroMs: number, a4 = 440): SweepRow[] {
  return OFFSETS.map((offset) => {
    const r = gradeAt(samples, sr, tl, zeroMs, offset, a4);
    return {
      offset, rhythm: r.rhythm, ideal: idealRhythm(offset), mean: r.mean, median: r.median,
      timed: r.timed, playable: r.playable, cue: perCue(r, offset),
    };
  });
}

/** One-line reading of a sweep. */
function summarise(rows: SweepRow[]) {
  const at = (o: number) => rows.find((r) => r.offset === o)!;
  const inner = rows.filter((r) => Math.abs(r.offset) <= 100 && r.mean != null);
  const bias = mean(inner.map((r) => r.mean! - r.offset)); // what the engine adds to the truth
  const best = Math.max(...rows.map((r) => r.rhythm ?? -1));
  const plateau = rows.filter((r) => (r.rhythm ?? -1) >= best - 1).map((r) => r.offset);
  const centre = (plateau[0] + plateau[plateau.length - 1]) / 2;
  const cue: Record<string, string> = {};
  for (const c of CUES) {
    const v = inner.filter((r) => r.cue[c].n > 0 && r.cue[c].mean != null);
    cue[c] = v.length ? `${r1(mean(v.map((r) => r.cue[c].mean!)))} (n≈${Math.round(mean(v.map((r) => r.cue[c].n))!)})` : "—";
  }
  return {
    bias, centre, best,
    at: Object.fromEntries([-80, -40, 0, 40, 80].map((o) => [o, at(o).rhythm])),
    timedAt0: `${at(0).timed}/${at(0).playable}`,
    cue,
  };
}

/** The sweep seen from where the ENGINE puts the click: the offset at which its median
 *  reading is zero, and the score 40 ms either side of it. A fair engine gives the same
 *  score both sides, whatever the centre turns out to be. */
function centred(rows: SweepRow[], hint = 0): { centre: number | null; at: (number | null)[] } {
  // A sparse take can alias at the far end of the sweep and cross zero twice: take the
  // crossing nearest `hint` (minus the engine's measured bias, when that is known).
  let centre: number | null = null;
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i].median;
    const b = rows[i + 1].median;
    if (a != null && b != null && a <= 0 && b >= 0 && b > a) {
      const c = rows[i].offset + ((0 - a) * (rows[i + 1].offset - rows[i].offset)) / (b - a);
      if (centre == null || Math.abs(c - hint) < Math.abs(centre - hint)) centre = c;
    }
  }
  const at = (o: number): number | null => {
    if (o < rows[0].offset || o > rows[rows.length - 1].offset) return null;
    const i = Math.min(rows.length - 2, Math.max(0, Math.floor((o - rows[0].offset) / 10)));
    const a = rows[i].rhythm;
    const b = rows[i + 1].rhythm;
    if (a == null || b == null) return null;
    return a + ((o - rows[i].offset) / 10) * (b - a);
  };
  return { centre, at: centre == null ? [null, null, null] : [at(centre - 40), at(centre), at(centre + 40)] };
}

function printSweep(title: string, rows: SweepRow[]) {
  const s = summarise(rows);
  console.log(
    `${title}\n   bias ${r1(s.bias)} ms · score peaks around ${s.centre >= 0 ? "+" : ""}${s.centre} ms · ` +
      `rhythm at −80/−40/0/+40/+80: ${[-80, -40, 0, 40, 80].map((o) => r1(s.at[o])).join(" / ")} ` +
      `(deserved ${[-80, -40, 0, 40, 80].map((o) => r1(idealRhythm(o))).join(" / ")}) · timed ${s.timedAt0}\n` +
      `   per cue (reading − truth, ms): attack ${s.cue.attack} · pitch ${s.cue.pitch} · reattack ${s.cue.reattack}`,
  );
  const c = centred(rows, -(s.bias ?? 0));
  console.log(
    `   about its own centre (${c.centre == null ? "outside the sweep" : (c.centre >= 0 ? "+" : "") + Math.round(c.centre) + " ms"}) −40/0/+40: ${c.at.map(r1).join(" / ")}`,
  );
  return { ...s, centred: c };
}

const PIECES: { id: string; file: string; label: string }[] = [
  { id: "minuet", file: "public/catalog/minuet-g-bwv-anh-116.timeline.json", label: "Minuet (120 bpm, eighths)" },
  { id: "scale", file: "poc/dist-fixtures/catalog/fx-int-clean.timeline.json", label: "D major scale (60 bpm, quarters)" },
  { id: "twinkle", file: "poc/dist-fixtures/catalog/fx-notes-ref.timeline.json", label: "Twinkle (80 bpm, repeated notes)" },
];

if (cmd === "synth") {
  const sr = Number(opt("sr", "48000"));
  const lead = 2000;
  const all: Record<string, unknown> = {};
  for (const p of PIECES) {
    const tl = loadTimeline(resolve(ROOT, p.file), p.label);
    const notes = synthNotes(tl);
    for (const art of ARTICULATIONS) {
      if (flag("quick") && !/abrupt|soft change$|quick attack$/.test(art.name)) continue;
      const t = Date.now();
      const samples = synthTake(notes, art, sr, lead);
      const rows = sweep(samples, sr, tl, lead);
      const s = printSweep(`SYNTH · ${p.label} · ${art.name} · ${sr} Hz  [${((Date.now() - t) / 1000).toFixed(0)} s]`, rows);
      all[`${p.id} | ${art.name}`] = { piece: p.label, articulation: art, sr, summary: s, rows };
    }
  }
  const tag = opt("tag", "current");
  writeFileSync(resolve(OUT, `synth-sweep.${tag}${sr === 48000 ? "" : "." + sr}.json`), JSON.stringify(all, null, 1));
} else if (cmd === "real") {
  const tag = opt("tag", "current");
  const takes = JSON.parse(readFileSync(resolve(ROOT, "poc/scoring/real-takes.json"), "utf8")) as {
    name: string; audio: string; timeline: string; zeroMs: number; a4?: number; note?: string;
  }[];
  const all: Record<string, unknown> = {};
  for (const t of takes) {
    const audio = resolve(ROOT, t.audio);
    if (!existsSync(audio)) { console.log(`skip ${t.name}: ${t.audio} not present`); continue; }
    const tl = loadTimeline(resolve(ROOT, t.timeline), t.name);
    const samples = decodeAudio(audio, 48000);
    const rows = sweep(samples, 48000, tl, t.zeroMs, t.a4 ?? 442);
    const s = printSweep(`REAL · ${t.name}${t.note ? " — " + t.note : ""}`, rows);
    all[t.name] = { ...t, summary: s, rows };
  }
  writeFileSync(resolve(OUT, `real-sweep.${tag}.json`), JSON.stringify(all, null, 1));
} else if (cmd === "bundles") {
  const dir = resolve(opt("dir", resolve(ROOT, "poc/scoring/bundles")));
  const tag = opt("tag", "current");
  const all: Record<string, unknown> = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const b = JSON.parse(readFileSync(resolve(dir, f), "utf8"));
    const tl = { title: b.title, bpm: b.bpm, beatsPerMeasure: b.beatsPerMeasure, notes: b.timeline } as unknown as PlayTimeline;
    const frames: RawFrame[] = b.frames.map((x: number[]) => ({ beat: x[0], hz: x[1], clarity: x[2], rms: x[3], voiced: !!x[4] }));
    const beatMs = 60000 / tl.bpm;
    const countIn = b.beatsPerMeasure ?? tl.beatsPerMeasure ?? 4;
    const base = gradeRhythm(frames, tl, { a4: b.a4 ?? 440, countInBeats: countIn, retime });
    const cue = perCue(base, 0);
    // Sweep: move everything the PLAYER did (frames after the count-in) and leave the
    // count-in clicks where the app put them.
    const rows = OFFSETS.map((offset) => {
      const moved = frames.map((fr) => (fr.beat > -0.3 ? { ...fr, beat: fr.beat + offset / beatMs } : fr));
      const r = gradeRhythm(moved, tl, { a4: b.a4 ?? 440, countInBeats: countIn, retime });
      return { offset, rhythm: r.rhythm, mean: r.mean, median: r.median, timed: r.timed, playable: r.playable };
    });
    console.log(
      `BUNDLE · ${basename(f, ".json")} · ${tl.bpm} bpm · clicks ${r1(base.clickOffsetMs)} ms → clock ${r1(base.clockMs)} ms · ` +
        `rhythm ${r1(base.rhythm)} · timed ${base.timed}/${base.playable} · median ${r1(base.median)} · ` +
        `per cue: ${CUES.map((c) => `${c} ${r1(cue[c].mean)} (n=${cue[c].n})`).join(" · ")}`,
    );
    console.log(`   shifted −80/−40/0/+40/+80: ${[-80, -40, 0, 40, 80].map((o) => r1(rows.find((r) => r.offset === o)!.rhythm)).join(" / ")}`);
    all[basename(f, ".json")] = { bpm: tl.bpm, latencyMs: b.latencyMs, pipelineMs: b.pipelineMs, base: { ...base, onsets: undefined, timings: base.timings, cues: base.cues }, cue, rows };
  }
  writeFileSync(resolve(OUT, `bundles.${tag}.json`), JSON.stringify(all, null, 1));
} else if (cmd === "tempo") {
  // Tempo × note length: one D major scale (up and down), every note the same length,
  // at each tempo — are the bias and the symmetry properties of the piece, or of the engine?
  const sr = 48000;
  const lead = 2000;
  const midis = [62, 64, 66, 67, 69, 71, 73, 74, 73, 71, 69, 67, 66, 64, 62];
  const all: Record<string, unknown> = {};
  const arts = ARTICULATIONS.filter((a) => /soft change$|quick attack$/.test(a.name));
  for (const art of arts) {
    for (const bpm of [40, 60, 90, 120, 160]) {
      for (const [label, beats] of [["quarters", 1], ["eighths", 0.5]] as const) {
        const durMs = (beats * 60000) / bpm;
        if (durMs < 180) continue; // shorter than the detector's 85 ms window can resolve twice over
        const tl = {
          title: "scale", bpm, beatsPerMeasure: 4,
          notes: midis.map((m, i) => ({
            name: `n${m}`, display: `n${m}`, beatStart: i * beats, durationBeats: beats, isRest: false,
            targetHz440: 440 * Math.pow(2, (m - 69) / 12),
          })),
        } as unknown as PlayTimeline;
        const samples = synthTake(synthNotes(tl), art, sr, lead);
        const rows = sweep(samples, sr, tl, lead);
        const s = summarise(rows);
        const c = centred(rows, -(s.bias ?? 0));
        console.log(
          `TEMPO · ${art.name} · ${bpm} bpm ${label} (${Math.round(durMs)} ms notes): reads ${r1(s.bias)} ms from the truth · ` +
            `about its own centre (${c.centre == null ? "—" : (c.centre >= 0 ? "+" : "") + Math.round(c.centre)} ms) −40/0/+40: ${c.at.map(r1).join(" / ")} · timed ${s.timedAt0}`,
        );
        all[`${art.name} | ${bpm} | ${label}`] = { bpm, durMs, articulation: art.name, summary: s, centred: c, rows };
      }
    }
  }
  writeFileSync(resolve(OUT, "tempo-matrix.current.json"), JSON.stringify(all, null, 1));
} else {
  console.error("usage: timing.ts synth|real|bundles|tempo");
  process.exit(2);
}
