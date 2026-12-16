/**
 * An INDEPENDENT onset reference, for establishing when notes really began in a
 * recording without trusting the app's pipeline (or assuming the player was on time).
 *
 * It shares nothing with the app's rhythm chain: no 85 ms analysis window, no pitch
 * detector, no rms thresholds, no fitted constants. It is score-informed and works at
 * 2 ms steps:
 *
 *   - a note at a NEW pitch: the energy at that note's own partials (those the previous
 *     note has no partial near), read with a short Hann window; the onset is where that
 *     energy has risen halfway from its floor to its settled level;
 *   - a REPEATED pitch, or a note after silence: the same half-rise on broadband
 *     short-window energy, measured from the dip (or silence) before the note.
 *
 * "Halfway up in energy" is a level-independent, window-symmetric definition: for an
 * abrupt start it is the start itself; for a slow bowed attack it sits partway up the
 * swell, near where the note is heard to begin. lib/synth.ts takes (exact truth) are
 * used to measure this reference's own error before it is trusted on real audio.
 */
export interface RefNote {
  /** Expected start on the buffer's clock, ms (grid position). */
  gridMs: number;
  durMs: number;
  hz: number;
}

export interface RefOnset {
  /** Estimated start, ms on the buffer's clock; null when no clear rise was found. */
  ms: number | null;
  kind: "partials" | "energy";
}

const TWO_PI = 2 * Math.PI;

/** |X(f)|² of a Hann-windowed frame centred at `centre` (samples), by direct projection. */
function bandEnergy(x: Float32Array, centre: number, n: number, sr: number, hz: number, hann: Float64Array): number {
  const start = Math.round(centre - n / 2);
  if (start < 0 || start + n > x.length) return 0;
  const w = (TWO_PI * hz) / sr;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  let c = 1;
  let s = 0;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const v = x[start + i] * hann[i];
    re += v * c;
    im += v * s;
    const nc = c * cw - s * sw;
    s = s * cw + c * sw;
    c = nc;
  }
  return (re * re + im * im) / (n * n);
}

function frameEnergy(x: Float32Array, centre: number, n: number, hann: Float64Array): number {
  const start = Math.round(centre - n / 2);
  if (start < 0 || start + n > x.length) return 0;
  let e = 0;
  for (let i = 0; i < n; i++) {
    const v = x[start + i] * hann[i];
    e += v * v;
  }
  return e / n;
}

const hannCache = new Map<number, Float64Array>();
function hannWindow(n: number): Float64Array {
  let h = hannCache.get(n);
  if (!h) {
    h = new Float64Array(n);
    for (let i = 0; i < n; i++) h[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / (n - 1));
    hannCache.set(n, h);
  }
  return h;
}

function quantile(v: number[], q: number): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * q)))];
}

/** Partials of `hz` that sit clear of every partial of `otherHz` (so they are silent
 *  while only the other note sounds). */
function ownPartials(hz: number, otherHz: number, sr: number, clearHz: number): number[] {
  const out: number[] = [];
  for (let h = 1; h <= 12 && h * hz < 0.42 * sr && out.length < 5; h++) {
    const f = h * hz;
    let clear = true;
    for (let k = 1; k <= 24 && k * otherHz < f + clearHz * 2; k++) {
      if (Math.abs(k * otherHz - f) < clearHz) { clear = false; break; }
    }
    if (clear) out.push(f);
  }
  return out;
}

/** First sustained upward crossing of `level`, linearly interpolated (index units). */
function risingCross(curve: number[], level: number, from: number, hold: number): number | null {
  for (let i = Math.max(1, from); i < curve.length; i++) {
    if (curve[i] >= level && curve[i - 1] < level) {
      let ok = true;
      for (let j = i; j < Math.min(curve.length, i + hold); j++) if (curve[j] < level) { ok = false; break; }
      if (!ok) continue;
      return i - 1 + (level - curve[i - 1]) / (curve[i] - curve[i - 1]);
    }
  }
  return null;
}

export interface RefOptions {
  /** Step between analysis frames, ms. */
  stepMs?: number;
  /** Follow a drifting player: weight of the newest measured offset in the search centre. */
  driftEma?: number;
}

/**
 * Estimate every note's start. `notes` are in order; a note whose previous note ends
 * at its own start and has a different pitch is read from its partials, anything else
 * from broadband energy.
 */
export function referenceOnsets(x: Float32Array, sr: number, notes: readonly RefNote[], opts: RefOptions = {}): RefOnset[] {
  const stepMs = opts.stepMs ?? 2;
  const ema = opts.driftEma ?? 0.3;
  const step = (stepMs * sr) / 1000;
  const nP = 2048; // partial analysis: ~43 ms Hann (≈21 ms effective), main lobe ±47 Hz at 48 kHz
  const nE = 1024; // broadband energy: ~21 ms Hann
  const clearHz = (2.6 * sr) / nP;
  const out: RefOnset[] = [];
  let drift = 0;

  for (let k = 0; k < notes.length; k++) {
    const n = notes[k];
    const prev = k > 0 ? notes[k - 1] : null;
    const next = k + 1 < notes.length ? notes[k + 1] : null;
    const legato = !!prev && Math.abs(prev.gridMs + prev.durMs - n.gridMs) < 1;
    const cents = prev ? Math.abs(1200 * Math.log2(n.hz / prev.hz)) : 0;
    const usePartials = legato && cents >= 80;
    const gapBefore = prev ? n.gridMs - prev.gridMs : 600;
    const gapAfter = next ? next.gridMs - n.gridMs : n.durMs;
    // Look half an inter-onset interval either side of where the note is expected
    // (grid + the player's recent drift), and a little beyond for the settled level.
    const back = Math.min(0.5 * gapBefore, 220);
    const fwd = Math.min(0.5 * gapAfter, 220);
    const centreMs = n.gridMs + drift;
    const t0 = centreMs - back;
    const settleMs = Math.min(Math.max(0.6 * gapAfter, 60), 160);
    const t1 = centreMs + fwd + settleMs;
    const count = Math.max(4, Math.floor((t1 - t0) / stepMs));
    const curve: number[] = new Array(count);
    let kind: RefOnset["kind"] = "energy";

    const partials = usePartials ? ownPartials(n.hz, prev!.hz, sr, clearHz) : [];
    if (usePartials && partials.length >= 1) {
      kind = "partials";
      const hann = hannWindow(nP);
      for (let i = 0; i < count; i++) {
        const c = ((t0 + i * stepMs) * sr) / 1000;
        let e = 0;
        for (const f of partials) {
          // The player may sit off the printed pitch: take the best of three tunings.
          e += Math.max(
            bandEnergy(x, c, nP, sr, f * 0.9857, hann),
            bandEnergy(x, c, nP, sr, f, hann),
            bandEnergy(x, c, nP, sr, f * 1.0145, hann),
          );
        }
        curve[i] = e;
      }
    } else {
      const hann = hannWindow(nE);
      for (let i = 0; i < count; i++) curve[i] = frameEnergy(x, ((t0 + i * stepMs) * sr) / 1000, nE, hann);
    }
    void step;

    // Floor = the lowest stretch inside the search span (before the note, or the dip of
    // a bow change); settled = the level the note reaches after it.
    const searchEnd = Math.min(count - 1, Math.round((back + fwd) / stepMs));
    let minIdx = 0;
    for (let i = 1; i <= searchEnd; i++) if (curve[i] < curve[minIdx]) minIdx = i;
    const floor = curve[minIdx];
    const after = curve.slice(minIdx, Math.min(count, minIdx + Math.round((fwd + settleMs) / stepMs)));
    const settled = quantile(after, 0.8);
    let ms: number | null = null;
    if (settled > floor * 2 && settled > 1e-12) {
      const cross = risingCross(curve, floor + 0.5 * (settled - floor), minIdx, Math.round(12 / stepMs));
      if (cross != null) ms = t0 + cross * stepMs;
    }
    if (ms != null) drift = drift * (1 - ema) + (ms - n.gridMs) * ema;
    out.push({ ms, kind });
  }
  return out;
}
