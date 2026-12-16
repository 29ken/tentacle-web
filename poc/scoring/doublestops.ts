/**
 * Double-stop scoring probe — the app's own code, no audio.
 *
 *   node poc/scoring/run.mjs doublestops.ts [--tag before|after]
 *
 * Builds a short piece (two single notes, then four double stops, one per bar) and
 * walks one voice of every double stop through a range of errors while the other
 * stays put. For each case it prints what the player would see: the pitch score,
 * completeness, overall, the note colour, the bar's heatmap credit, whether the bar
 * is listed as weak, the weakest-notes line and the recommendations.
 *
 * Voice readings are expressed the way the app measures them: the LOWER voice as
 * drift from concert pitch, the UPPER as error in the interval against its just size.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_BANDS } from "../../src/scoring/grade.ts";
import { measureHeat } from "../../src/scoring/heatmap.ts";
import { gradeChordVoices, liveParts, type LiveNoteState } from "../../src/live/liveScoring.ts";
import type { PlayTimeline, TimelineNote } from "../../src/live/timeline.ts";
import { buildLocalReport } from "../../src/report/localReport.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const OUT = resolve(ROOT, "poc/findings/scoring");
mkdirSync(OUT, { recursive: true });
const args = process.argv.slice(2);
const tag = args.includes("--tag") ? args[args.indexOf("--tag") + 1] : "current";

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

/** Bars 1-2: single notes. Bars 3-6: a sixth, a third, a fifth, an octave. */
const NOTES: TimelineNote[] = [
  tlNote("D4", 0, [62]),
  tlNote("A4", 4, [69]),
  tlNote("D4+B4", 8, [62, 71]),
  tlNote("G4+B4", 12, [67, 71]),
  tlNote("D4+A4", 16, [62, 69]),
  tlNote("D4+D5", 20, [62, 74]), // octave: the upper voice is masked by the lower's 2nd harmonic
];
const TL = { title: "probe", bpm: 60, beatsPerMeasure: 4, notes: NOTES } as unknown as PlayTimeline;

type Voices = (number | null)[];
function take(voicesFor: (i: number) => Voices): LiveNoteState[] {
  return NOTES.map((n, i): LiveNoteState => {
    const base: LiveNoteState = { note: n.display, isRest: false, grade: "green", cents: 0, extentCents: 0, timingMs: 0 };
    if (!n.chordHzs440) return base;
    const g = gradeChordVoices(voicesFor(i), n, 440, false, DEFAULT_BANDS);
    return g ? { ...base, grade: g.grade, cents: g.cents ?? base.cents, voices: g.voices } : base;
  });
}

function describe(label: string, voicesFor: (i: number) => Voices) {
  const notes = take(voicesFor);
  const parts = liveParts(notes, TL, 440, false);
  const report = buildLocalReport({ notes, parts, overall: parts.overall, tone: null, a4: 440, partial: false, timeline: TL });
  const heat = report ? measureHeat(report.notes) : [];
  const a = report?.analysis;
  const row = {
    case: label,
    pitch: parts.pitch,
    completeness: Math.round(parts.completeness * 1000) / 1000,
    overall: parts.overall,
    colours: notes.slice(2).map((n) => n.grade).join(" "),
    heat: heat.slice(2).map((c) => c.credit).join(" "),
    weakBars: (a?.weakest_measures ?? []).map((w) => `${w.measure}:${w.score}`).join(" ") || "—",
    weakNotes: (a?.weakest_notes ?? []).map((w) => `${w.pitch_name} ${w.grade} ${w.cents_off ?? "–"}¢`).join(", ") || "—",
    tendency: a?.pitch_tendency_cents ?? null,
    advice: (a?.recommendations ?? []).map((r) => r.split(" — ")[0].split(". ")[0]).join(" | "),
  };
  return row;
}

const rows: ReturnType<typeof describe>[] = [];
// The masked upper voice of the octave (bar 6) is never readable — as in the app.
const withOctave = (i: number, v: Voices): Voices => (i === 5 ? [v[0], null] : v);

rows.push(describe("all voices in tune", (i) => withOctave(i, [0, 0])));
for (const c of [-80, -40, -20, 20, 40, 80]) rows.push(describe(`upper voice ${c > 0 ? "+" : ""}${c}¢, lower in tune`, (i) => withOctave(i, [0, c])));
for (const c of [-80, -40, -20, 20, 40, 80]) rows.push(describe(`lower voice ${c > 0 ? "+" : ""}${c}¢ drift, interval pure`, (i) => withOctave(i, [c, 0])));
rows.push(describe("both voices off: lower +40¢, interval +40¢", (i) => withOctave(i, [40, 40])));
rows.push(describe("upper voice never sounds (bars 3-5)", (i) => withOctave(i, [0, null])));
rows.push(describe("lower voice never sounds (bars 3-5)", (i) => (i === 5 ? [0, null] : [null, 0])));
rows.push(describe("octave only: its masked upper voice unreadable", (i) => withOctave(i, [0, 0])));
rows.push(describe("one bar only: bar 3 upper +40¢", (i) => withOctave(i, i === 2 ? [0, 40] : [0, 0])));

console.log(`Double-stop probe (${tag}) — 2 single notes + 4 double stops, one per bar`);
for (const r of rows) {
  console.log(
    `${r.case.padEnd(48)} pitch ${String(r.pitch).padStart(5)}  complete ${String(r.completeness).padStart(5)}  overall ${String(r.overall).padStart(5)}  ` +
      `colours [${r.colours}]  bar credit [${r.heat}]  weak bars ${r.weakBars}`,
  );
  console.log(`${" ".repeat(48)} weakest notes: ${r.weakNotes} · tendency ${r.tendency}¢ · advice: ${r.advice}`);
}
writeFileSync(resolve(OUT, `doublestops.${tag}.json`), JSON.stringify(rows, null, 1));
