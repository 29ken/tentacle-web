#!/usr/bin/env node
/**
 * Compare the browser's live grading with the server analysis of the same recording.
 *
 * Neither engine is treated as ground truth: this reports where they agree, where they
 * differ, and by how much. Inputs are files other scripts already wrote:
 *   poc/findings/runs/<run>.json      (acceptance.mjs — what the browser saved)
 *   poc/findings/server/<name>.json   (server_reference.py — the original /analyze path)
 * Pairings live in poc/fixtures/pairs.json.
 *
 * Usage: node poc/scripts/compare.mjs      → poc/findings/comparison.md + comparison.json
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const F = (p) => resolve(ROOT, "poc/findings", p);
const readJson = async (p) => JSON.parse(await readFile(p, "utf8"));

const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const corr = (x, y) => {
  if (x.length < 3) return null;
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
};
const r1 = (v) => (v == null || Number.isNaN(v) ? "—" : (Math.round(v * 10) / 10).toFixed(1));
const r2 = (v) => (v == null || Number.isNaN(v) ? "—" : (Math.round(v * 100) / 100).toFixed(2));
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : "—");
const norm = (name) => String(name ?? "").replace(/♯/g, "#").replace(/♭/g, "b");
const beatKey = (b) => (Math.round(b * 1000) / 1000).toFixed(3);

/** Pair notes by where they sit in the score (beat), then by pitch name for chord voices. */
function joinNotes(live, server) {
  const byBeat = new Map();
  for (const s of server) {
    const k = beatKey(s.beat_start);
    if (!byBeat.has(k)) byBeat.set(k, []);
    byBeat.get(k).push(s);
  }
  const pairs = [];
  for (const l of live) {
    const cands = byBeat.get(beatKey(l.beat_start)) ?? [];
    const s = cands.find((c) => norm(c.pitch_name) === norm(l.pitch_name)) ?? (cands.length === 1 ? cands[0] : null);
    if (s) pairs.push([l, s]);
  }
  return pairs;
}

function compareOne(pair, run, server) {
  const sr = run.savedRun;
  const live = sr.detail.notes;
  const la = sr.detail.analysis ?? {};
  const out = { ...pair, a4: { live: sr.a4, server: server.a4 }, liveScores: { overall: sr.overall, pitch: sr.pitch, rhythm: sr.rhythm } };
  out.sections = {};
  for (const mode of ["click", "auto"]) {
    const g = server[mode];
    if (!g) continue;
    const pairs = joinNotes(live, g.notes);
    const both = pairs.filter(([l, s]) => l.cents_off != null && s.cents_off != null && l.grade !== "missing" && s.grade !== "missing");
    const dC = both.map(([l, s]) => l.cents_off - s.cents_off);
    const absC = dC.map(Math.abs);
    const grades = ["green", "yellow", "red", "missing"];
    const matrix = Object.fromEntries(grades.map((a) => [a, Object.fromEntries(grades.map((b) => [b, 0]))]));
    for (const [l, s] of pairs) if (matrix[l.grade] && matrix[l.grade][s.grade] != null) matrix[l.grade][s.grade] += 1;
    const same = pairs.filter(([l, s]) => l.grade === s.grade).length;
    const opposite = pairs.filter(([l, s]) => (l.grade === "green" && s.grade === "red") || (l.grade === "red" && s.grade === "green")).length;
    const timed = pairs.filter(([l, s]) => l.timing_ms_off != null && s.timing_ms_off != null);
    const dT = timed.map(([l, s]) => l.timing_ms_off - s.timing_ms_off);
    const onBeat = timed.filter(([l]) => Math.abs(l.beat_start - Math.round(l.beat_start)) < 1e-6);
    const offBeat = timed.filter(([l]) => Math.abs(l.beat_start - Math.round(l.beat_start)) >= 1e-6);
    const disagreements = both
      .filter(([l, s]) => Math.abs(l.cents_off - s.cents_off) > 25)
      .map(([l, s]) => ({ index: l.index, measure: l.measure, note: norm(l.pitch_name), live_cents: l.cents_off, server_cents: s.cents_off, live_grade: l.grade, server_grade: s.grade, server_octave_off: s.octave_off ?? 0 }));
    out.sections[mode] = {
      serverScores: { overall: g.overall_score, pitch: g.pitch_score, rhythm: g.rhythm_score, tempo_bpm: g.tempo_bpm, timing_bpm: g.timing_bpm },
      notes: { live: live.length, server: g.notes.length, paired: pairs.length, bothHeard: both.length },
      heard: {
        live: live.filter((n) => n.grade !== "missing").length,
        server: g.notes.filter((n) => n.grade !== "missing").length,
      },
      cents: {
        meanDiff: mean(dC), medianAbsDiff: median(absC),
        within5: absC.filter((v) => v <= 5).length, within10: absC.filter((v) => v <= 10).length,
        within15: absC.filter((v) => v <= 15).length, n: absC.length,
        correlation: corr(both.map(([l]) => l.cents_off), both.map(([, s]) => s.cents_off)),
      },
      grades: { same, opposite, paired: pairs.length, matrix },
      timing: {
        n: timed.length,
        liveTimed: live.filter((n) => n.timing_ms_off != null).length,
        serverTimed: g.notes.filter((n) => n.timing_ms_off != null).length,
        liveMean: mean(timed.map(([l]) => l.timing_ms_off)), serverMean: mean(timed.map(([, s]) => s.timing_ms_off)),
        meanDiff: mean(dT), medianAbsDiff: median(dT.map(Math.abs)),
        correlation: corr(timed.map(([l]) => l.timing_ms_off), timed.map(([, s]) => s.timing_ms_off)),
        onBeat: { n: onBeat.length, live: mean(onBeat.map(([l]) => l.timing_ms_off)), server: mean(onBeat.map(([, s]) => s.timing_ms_off)) },
        offBeat: { n: offBeat.length, live: mean(offBeat.map(([l]) => l.timing_ms_off)), server: mean(offBeat.map(([, s]) => s.timing_ms_off)) },
      },
      analysis: {
        tendency: [la.pitch_tendency_cents, g.analysis?.pitch_tendency_cents],
        sharp: [la.sharp_note_count, g.analysis?.sharp_note_count],
        flat: [la.flat_note_count, g.analysis?.flat_note_count],
        timingTendency: [la.timing_tendency_ms, g.analysis?.timing_tendency_ms],
        steadiness: [la.steadiness_cents, g.analysis?.steadiness_cents],
        vibratoRate: [la.vibrato_rate_hz, g.analysis?.vibrato_rate_hz],
        vibratoExtent: [la.vibrato_extent_cents, g.analysis?.vibrato_extent_cents],
        vibratoCoverage: [la.vibrato_coverage, g.analysis?.vibrato_coverage],
        dynamicRange: [la.dynamic_range_db, g.analysis?.dynamic_range_db],
        weakestMeasures: [(la.weakest_measures ?? []).map((m) => m.measure), (g.analysis?.weakest_measures ?? []).map((m) => m.measure)],
        gestures: [la.gesture_counts ?? null, g.analysis?.gesture_counts ?? null],
        octaveErrors: [null, g.notes.filter((n) => (n.octave_off ?? 0) !== 0).length],
      },
      disagreements,
      chordNotes: pairs
        .filter(([l, s]) => (l.chord_notes?.length ?? 0) > 0 || (s.chord_notes?.length ?? 0) > 0)
        .map(([l, s]) => ({
          beat: l.beat_start,
          live: (l.chord_notes ?? []).map((c) => ({ note: norm(c.pitch_name), cents: c.cents_off, grade: c.grade, assumed: c.assumed ?? false })),
          server: (s.chord_notes ?? []).map((c) => ({ note: norm(c.pitch_name), cents: c.cents_off, grade: c.grade, assumed: c.assumed ?? false })),
        })),
    };
  }
  return out;
}

function render(results) {
  const L = [];
  L.push("# Live (browser) grading vs server analysis — measured comparison", "");
  L.push("Generated by `poc/scripts/compare.mjs`. Every row is the SAME recording graded twice:", "");
  L.push("- **Live** — the web build in headless Chromium, hearing the recording through a simulated microphone, graded in real time by the in-browser engine (what the web release would ship).");
  L.push("- **Server** — the original `/analyze` path run offline on the file (`poc/scripts/server_reference.py`), in two timing modes: **click** (timing judged against the stated metronome tempo — the same question the live engine answers) and **auto** (the server fits the player's own tempo first).");
  L.push("", "Neither is ground truth. Where the takes have a known intended error (the `val_*` exercises were recorded with deliberate mistakes), that intent is noted as a third reference.", "");

  L.push("## Scores", "");
  L.push("| Take | A4 | Live overall / pitch / rhythm | Server (click) | Server (auto) | Server fitted tempo |");
  L.push("|---|---|---|---|---|---|");
  for (const r of results) {
    const c = r.sections.click?.serverScores, a = r.sections.auto?.serverScores;
    L.push(`| ${r.label} | ${r.a4.live} / ${r.a4.server} | ${r1(r.liveScores.overall)} / ${r1(r.liveScores.pitch)} / ${r1(r.liveScores.rhythm)} | ${c ? `${r1(c.overall)} / ${r1(c.pitch)} / ${r1(c.rhythm)}` : "—"} | ${a ? `${r1(a.overall)} / ${r1(a.pitch)} / ${r1(a.rhythm)}` : "—"} | ${a ? r1(a.tempo_bpm) : "—"} |`);
  }

  L.push("", "## Intonation, note by note (live − server, cents)", "");
  L.push("| Take | Notes paired | Heard live / server | Mean diff | Median abs diff | Within ±5¢ | ±10¢ | ±15¢ | Correlation | Same grade | Green↔red flips |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    const s = r.sections.click ?? r.sections.auto;
    L.push(`| ${r.label} | ${s.notes.paired} | ${s.heard.live} / ${s.heard.server} | ${r1(s.cents.meanDiff)} | ${r1(s.cents.medianAbsDiff)} | ${pct(s.cents.within5, s.cents.n)} | ${pct(s.cents.within10, s.cents.n)} | ${pct(s.cents.within15, s.cents.n)} | ${r2(s.cents.correlation)} | ${s.grades.same}/${s.grades.paired} (${pct(s.grades.same, s.grades.paired)}) | ${s.grades.opposite} |`);
  }

  L.push("", "## Timing, note by note (ms; negative = early)", "");
  L.push("| Take | Notes timed live / server | Live mean | Server mean (click) | Mean diff | Median abs diff | Correlation | On-beat notes live / server | Off-beat notes live / server |");
  L.push("|---|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    const t = r.sections.click?.timing;
    if (!t) continue;
    L.push(`| ${r.label} | ${t.liveTimed} / ${t.serverTimed} | ${r1(t.liveMean)} | ${r1(t.serverMean)} | ${r1(t.meanDiff)} | ${r1(t.medianAbsDiff)} | ${r2(t.correlation)} | ${r1(t.onBeat.live)} / ${r1(t.onBeat.server)} (n=${t.onBeat.n}) | ${r1(t.offBeat.live)} / ${r1(t.offBeat.server)} (n=${t.offBeat.n}) |`);
  }

  L.push("", "## Derived measurements (live / server)", "");
  L.push("| Take | Tendency ¢ | Sharp notes | Flat notes | Steadiness ¢ | Vibrato Hz | Vibrato width ¢ | Vibrato coverage | Dynamic range dB | Weakest measures | Slides (server only) | Octave errors (server only) |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  const two = (p, f = r1) => `${f(p[0])} / ${f(p[1])}`;
  for (const r of results) {
    const a = (r.sections.click ?? r.sections.auto).analysis;
    const g = a.gestures[1] ? Object.entries(a.gestures[1]).map(([k, v]) => `${k} ${v}`).join(", ") || "none" : "—";
    L.push(`| ${r.label} | ${two(a.tendency)} | ${a.sharp[0] ?? "—"} / ${a.sharp[1] ?? "—"} | ${a.flat[0] ?? "—"} / ${a.flat[1] ?? "—"} | ${two(a.steadiness)} | ${two(a.vibratoRate, r2)} | ${two(a.vibratoExtent)} | ${two(a.vibratoCoverage, r2)} | ${two(a.dynamicRange)} | ${a.weakestMeasures[0].join(", ") || "—"} / ${a.weakestMeasures[1].join(", ") || "—"} | ${g} | ${a.octaveErrors[1]} |`);
  }

  L.push("", "## Notes where the two engines differ by more than 25¢", "");
  for (const r of results) {
    const d = (r.sections.click ?? r.sections.auto).disagreements;
    L.push(`**${r.label}** — ${d.length ? "" : "none."}`);
    if (d.length) {
      L.push("", "| # | Measure | Note | Live ¢ (grade) | Server ¢ (grade) | Server octave flag |", "|---|---|---|---|---|---|");
      for (const x of d) L.push(`| ${x.index} | ${x.measure ?? "—"} | ${x.note} | ${x.live_cents} (${x.live_grade}) | ${x.server_cents} (${x.server_grade}) | ${x.server_octave_off || ""} |`);
    }
    L.push("");
  }

  const chords = results.filter((r) => (r.sections.click ?? r.sections.auto).chordNotes.length);
  if (chords.length) {
    L.push("## Double stops (each voice: cents, grade; `assumed` = not separately heard)", "");
    for (const r of chords) {
      L.push(`**${r.label}**`, "", "| Beat | Live voices | Server voices |", "|---|---|---|");
      const fmt = (v) => v.map((c) => `${c.note} ${c.cents ?? "—"}¢ ${c.grade}${c.assumed ? " (assumed)" : ""}`).join(" · ") || "—";
      for (const c of (r.sections.click ?? r.sections.auto).chordNotes) L.push(`| ${c.beat} | ${fmt(c.live)} | ${fmt(c.server)} |`);
      L.push("");
    }
  }

  const noted = results.filter((r) => r.intent);
  if (noted.length) {
    L.push("## Against the takes' known intent", "");
    for (const r of noted) L.push(`- **${r.label}** — ${r.intent}`);
    L.push("");
  }
  return L.join("\n") + "\n";
}

const pairs = await readJson(resolve(ROOT, "poc/fixtures/pairs.json"));
const results = [];
for (const p of pairs) {
  try {
    const run = await readJson(F(`runs/${p.run}.json`));
    const server = await readJson(F(`server/${p.server}.json`));
    if (!run.savedRun) throw new Error("run saved nothing");
    results.push(compareOne(p, run, server));
  } catch (e) {
    console.error(`skip ${p.run}: ${e.message}`);
  }
}
await writeFile(F("comparison.json"), JSON.stringify(results, null, 1));
await writeFile(F("comparison.md"), render(results));
console.log(`compared ${results.length} take(s) → poc/findings/comparison.md`);
