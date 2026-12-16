/**
 * Controlled synthetic takes with exact ground truth.
 *
 * Every note is its own voice: it starts at a known instant (the truth), rises over
 * `attackMs`, sustains, and after its end rings out with time constant `ringMs` (string
 * and room resonance — the previous note is still in the air while the next one starts).
 * Putting a `gapMs` of silence before each note makes the playing detached; leaving it
 * at 0 makes it legato. The model is deliberately simple and fully described by these
 * numbers, so a result can be traced to one physical property of the sound.
 *
 * "Truth" for a note is the instant its voice begins to sound. Where a different
 * definition matters (slow attacks), the experiments say so.
 */
export interface Articulation {
  name: string;
  /** Linear amplitude rise at the start of each note, ms. */
  attackMs: number;
  /** Exponential ring-out after each note ends, ms (0 = a 3 ms fade). */
  ringMs: number;
  /** Silence inserted before each note (the previous note is shortened), ms. */
  gapMs: number;
  /** Sustained rms of a note, full scale = 1. */
  level: number;
  /** Optional vibrato. */
  vibrato?: { hz: number; cents: number };
  /** Optional steady room noise, rms. */
  noise?: number;
}

export interface SynthNote {
  startMs: number;
  durMs: number;
  hz: number;
}

/** Deterministic pseudo-random numbers (so every run synthesises the same audio). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const HARMONICS = 8;

/**
 * Render `notes` (times relative to the take's beat zero) into mono samples.
 * `leadMs` of room tone precedes beat zero; the returned buffer's sample 0 is therefore
 * at −leadMs on the take's own clock.
 */
export function synthTake(
  notes: readonly SynthNote[],
  art: Articulation,
  sr: number,
  leadMs: number,
  tailMs = 600,
): Float32Array {
  const endMs = Math.max(...notes.map((n) => n.startMs + n.durMs)) + tailMs;
  const total = Math.ceil(((leadMs + endMs) / 1000) * sr);
  const out = new Float32Array(total);
  const rand = rng(12345);
  // Harmonic amplitudes 1/h give a bright, string-like spectrum; scale to the asked rms.
  let power = 0;
  for (let h = 1; h <= HARMONICS; h++) power += 1 / (h * h) / 2;
  const scale = art.level / Math.sqrt(power);

  for (const n of notes) {
    const startS = (leadMs + n.startMs) / 1000;
    const soundEndS = (leadMs + n.startMs + Math.max(20, n.durMs - art.gapMs)) / 1000;
    const ring = art.ringMs > 0 ? art.ringMs / 1000 : 0;
    const fade = 0.003;
    const tailS = ring > 0 ? ring * 7 : fade;
    const i0 = Math.max(0, Math.floor(startS * sr));
    const i1 = Math.min(total, Math.ceil((soundEndS + tailS) * sr));
    const attackS = Math.max(art.attackMs / 1000, 1 / sr);
    const phases = Array.from({ length: HARMONICS }, () => rand() * 2 * Math.PI);
    const maxH = Math.min(HARMONICS, Math.floor(sr / 2 / (n.hz * 1.05)));
    let phi = 0;
    for (let i = i0; i < i1; i++) {
      const t = i / sr;
      const since = t - startS;
      let env = since < attackS ? since / attackS : 1;
      if (t > soundEndS) {
        const after = t - soundEndS;
        env *= ring > 0 ? Math.exp(-after / ring) : Math.max(0, 1 - after / fade);
      }
      let hz = n.hz;
      if (art.vibrato) {
        hz *= Math.pow(2, (art.vibrato.cents / 1200) * Math.sin(2 * Math.PI * art.vibrato.hz * since));
      }
      phi += (2 * Math.PI * hz) / sr;
      let v = 0;
      for (let h = 1; h <= maxH; h++) v += Math.sin(h * phi + phases[h - 1]) / h;
      out[i] += v * env * scale;
    }
  }
  if (art.noise && art.noise > 0) {
    // Sum of uniforms ≈ gaussian; rms of (sum of 4 uniforms − 2) is sqrt(1/3).
    const k = art.noise / Math.sqrt(1 / 3);
    for (let i = 0; i < total; i++) out[i] += (rand() + rand() + rand() + rand() - 2) * k;
  }
  return out;
}

/** The articulations the timing experiments use. */
export const ARTICULATIONS: Articulation[] = [
  { name: "legato, abrupt change", attackMs: 5, ringMs: 10, gapMs: 0, level: 0.1 },
  { name: "legato, soft change", attackMs: 30, ringMs: 60, gapMs: 0, level: 0.1 },
  { name: "legato, resonant room", attackMs: 30, ringMs: 150, gapMs: 0, level: 0.1 },
  { name: "detached, quick attack", attackMs: 20, ringMs: 30, gapMs: 80, level: 0.1 },
  { name: "detached, slow attack", attackMs: 100, ringMs: 30, gapMs: 80, level: 0.1 },
  { name: "detached, quick attack, loud", attackMs: 20, ringMs: 30, gapMs: 80, level: 0.3 },
  { name: "detached, quick attack, soft", attackMs: 20, ringMs: 30, gapMs: 80, level: 0.02 },
  { name: "legato, soft change, vibrato + noise", attackMs: 30, ringMs: 60, gapMs: 0, level: 0.1, vibrato: { hz: 5.5, cents: 25 }, noise: 0.002 },
];
