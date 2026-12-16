/**
 * Ground truth for the rhythm investigation, independent of the app's rhythm chain.
 *
 *   node poc/scoring/run.mjs reference.ts validate     how good is the reference? (synthetic, exact truth)
 *   node poc/scoring/run.mjs reference.ts real         real violin takes: the PLAYER's timing profile
 *                                                      (reference vs grid) and the ENGINE's error
 *                                                      (app reading − reference), per cue
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { targetHzFor, type PlayTimeline } from "../../src/live/timeline.ts";
import { decodeAudio, framesFromSamples } from "./lib/pipeline.ts";
import { ARTICULATIONS, synthTake, type SynthNote } from "./lib/synth.ts";
import { CUES, gradeRhythm, loadTimeline, mean, median } from "./lib/chain.ts";
import { referenceOnsets, type RefNote } from "./lib/reference.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = resolve(ROOT, "poc/findings/scoring");
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const r1 = (v: number | null | undefined) => (v == null ? "—" : (Math.round(v * 10) / 10).toFixed(1));
const sd = (v: number[]) => {
  const m = mean(v);
  return m == null || v.length < 2 ? null : Math.sqrt(v.reduce((s, x) => s + (x - m) * (x - m), 0) / (v.length - 1));
};

/** One entry per note START (chords collapse to their lowest voice), with its timeline index. */
function starts(tl: PlayTimeline, a4: number): { idx: number; startMs: number; durMs: number; hz: number }[] {
  const beatMs = 60000 / tl.bpm;
  const out: { idx: number; startMs: number; durMs: number; hz: number }[] = [];
  let last = -1;
  tl.notes.forEach((n, idx) => {
    if (n.isRest || Math.abs(n.beatStart - last) < 1e-6) return;
    last = n.beatStart;
    out.push({ idx, startMs: n.beatStart * beatMs, durMs: n.durationBeats * beatMs, hz: targetHzFor(n, a4) });
  });
  return out;
}

const PIECES = [
  { id: "minuet", file: "public/catalog/minuet-g-bwv-anh-116.timeline.json", label: "Minuet (120 bpm)" },
  { id: "scale", file: "poc/dist-fixtures/catalog/fx-int-clean.timeline.json", label: "D major scale (60 bpm)" },
  { id: "twinkle", file: "poc/dist-fixtures/catalog/fx-notes-ref.timeline.json", label: "Twinkle (80 bpm)" },
];

/** Least-squares line y = a + b·x. */
function fit(xs: number[], ys: number[]): { a: number; b: number } {
  const mx = mean(xs)!;
  const my = mean(ys)!;
  const sxx = xs.reduce((s, x) => s + (x - mx) * (x - mx), 0);
  const b = sxx > 0 ? xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / sxx : 0;
  return { a: my - b * mx, b };
}

if (cmd === "validate") {
  const sr = 48000;
  const lead = 2000;
  const rows: Record<string, unknown>[] = [];
  for (const p of PIECES) {
    const tl = loadTimeline(resolve(ROOT, p.file), p.label);
    const st = starts(tl, 440);
    const notes: SynthNote[] = st.map((s) => ({ startMs: s.startMs, durMs: s.durMs, hz: s.hz }));
    for (const art of ARTICULATIONS) {
      const x = synthTake(notes, art, sr, lead);
      for (const playerOffset of [0, -60, 60]) {
        // The reference is told only the GRID; the take is shifted against it.
        const ref: RefNote[] = st.map((s) => ({ gridMs: lead - playerOffset + s.startMs, durMs: s.durMs, hz: s.hz }));
        const on = referenceOnsets(x, sr, ref);
        const err = on.map((o, i) => (o.ms == null ? null : o.ms - (lead + st[i].startMs)));
        const ok = err.filter((e): e is number => e != null);
        const byKind = (k: string) => ok.filter((_, i) => on.filter((o) => o.ms != null)[i].kind === k);
        const row = {
          piece: p.label, articulation: art.name, playerOffset,
          found: `${ok.length}/${st.length}`,
          meanErr: mean(ok), sdErr: sd(ok), maxAbs: Math.max(...ok.map(Math.abs)),
          partials: mean(byKind("partials")), energy: mean(byKind("energy")),
        };
        rows.push(row);
        if (playerOffset === 0)
          console.log(
            `REF vs TRUTH · ${p.label} · ${art.name}: found ${row.found} · error mean ${r1(row.meanErr)} ms, sd ${r1(row.sdErr)}, worst ${r1(row.maxAbs)} · ` +
              `partials ${r1(row.partials)} · energy ${r1(row.energy)}`,
          );
        else console.log(`     take shifted ${playerOffset > 0 ? "+" : ""}${playerOffset} ms: found ${row.found} · error mean ${r1(row.meanErr)} ms, sd ${r1(row.sdErr)}`);
      }
    }
  }
  writeFileSync(resolve(OUT, "reference-validation.json"), JSON.stringify(rows, null, 1));
} else if (cmd === "real") {
  const tag = opt("tag", "current");
  const takes = JSON.parse(readFileSync(resolve(ROOT, "poc/scoring/real-takes.json"), "utf8")) as {
    name: string; audio: string; timeline: string; zeroMs: number; a4?: number;
  }[];
  const all: Record<string, unknown> = {};
  for (const t of takes) {
    const audio = resolve(ROOT, t.audio);
    if (!existsSync(audio)) { console.log(`skip ${t.name}`); continue; }
    const sr = 48000;
    const a4 = t.a4 ?? 442;
    const tl = loadTimeline(resolve(ROOT, t.timeline), t.name);
    const st = starts(tl, a4);
    const x = decodeAudio(audio, sr);
    const ref = referenceOnsets(x, sr, st.map((s) => ({ gridMs: t.zeroMs + s.startMs, durMs: s.durMs, hz: s.hz })));
    const beatMs = 60000 / tl.bpm;
    const frames = framesFromSamples(x, sr).map((f) => ({ ...f, beat: (f.beat - t.zeroMs) / beatMs }));
    const app = gradeRhythm(frames, tl, { a4 });

    // The PLAYER, by the independent reference: offset from a grid at the printed tempo
    // anchored where the benchmark anchored it.
    const refOff = ref.map((o, i) => (o.ms == null ? null : o.ms - (t.zeroMs + st[i].startMs)));
    const have = st.map((s, i) => ({ s, i })).filter(({ i }) => refOff[i] != null);
    const xs = have.map(({ s }) => s.startMs / 1000);
    const ys = have.map(({ i }) => refOff[i]!);
    const line = fit(xs, ys);
    const resid = ys.map((y, j) => y - (line.a + line.b * xs[j]));
    const lengthS = (st[st.length - 1].startMs - st[0].startMs) / 1000;
    // Tempo the player actually held: the grid stretches by (1 + slope).
    const playedBpm = tl.bpm / (1 + line.b / 1000);

    // The ENGINE: its reading minus the reference, note by note, per cue.
    const diffs: { cue: string; d: number; idx: number }[] = [];
    st.forEach((s, i) => {
      const a = app.timings[s.idx];
      if (a == null || refOff[i] == null || app.cues[s.idx] == null) return;
      diffs.push({ cue: app.cues[s.idx]!, d: a - refOff[i]!, idx: s.idx });
    });
    const cue = Object.fromEntries(CUES.map((c) => {
      const v = diffs.filter((d) => d.cue === c).map((d) => d.d);
      return [c, { n: v.length, mean: mean(v), median: median(v), sd: sd(v) }];
    }));
    const allD = diffs.map((d) => d.d);
    console.log(
      `REAL · ${t.name}\n` +
        `   player, by the independent reference (${have.length}/${st.length} notes): first note ${r1(refOff[0])} ms from the anchor · ` +
        `mean ${r1(mean(ys))} · median ${r1(median(ys))} ms · trend ${r1(line.b)} ms per second (${r1(line.b * lengthS)} ms over the take; ` +
        `held ≈ ${playedBpm.toFixed(2)} bpm against a printed ${tl.bpm}) · scatter about the trend ±${r1(sd(resid))} ms\n` +
        `   engine reading (${app.timed}/${app.playable} timed): mean ${r1(app.mean)} · median ${r1(app.median)} ms · rhythm ${r1(app.rhythm)}\n` +
        `   engine − reference: all ${r1(mean(allD))} ms (median ${r1(median(allD))}, sd ${r1(sd(allD))}, n=${allD.length}) · ` +
        CUES.map((c) => `${c} ${r1(cue[c].mean)} (median ${r1(cue[c].median)}, sd ${r1(cue[c].sd)}, n=${cue[c].n})`).join(" · "),
    );
    all[t.name] = { ...t, refOff, line, playedBpm, engine: { mean: app.mean, median: app.median, rhythm: app.rhythm, timed: app.timed }, cue, diffs };
  }
  writeFileSync(resolve(OUT, `real-vs-reference.${tag}.json`), JSON.stringify(all, null, 1));
} else {
  console.error("usage: reference.ts validate|real");
  process.exit(2);
}
