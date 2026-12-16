/**
 * An evaluated-but-NOT-adopted variant of the "sound after silence" cue's timing, kept
 * here (outside the app) so its numbers in poc/findings/SCORING.md can be reproduced:
 *
 *   node poc/scoring/run.mjs timing.ts bundles --variant attack-level --tag attack-level-prototype
 *
 * The app times an attack at the first analysis hop whose level reaches a FIXED loudness
 * (rms 0.008). A soft entry reaches that late on its rise, so it is timed late. This
 * variant keeps the app's detection exactly as it is and only re-times each attack: when
 * the fixed threshold sits high on the note's own rise, the time is taken where the level
 * first reached 35% of what the note settles at (never below the quiet threshold). 0.35
 * is where the fixed threshold sat on the staccato takes the cue's delay was fitted on.
 *
 * Why it was not adopted: see "The soft-entry weakness" in SCORING.md.
 */
import { DEFAULT_ONSET_CONFIG, type Onset, type RawFrame } from "../../../src/live/onsets.ts";

export const ATTACK_LEVEL_RATIO = 0.35;
/** Hops in which the note's settled level is read: the four a window takes to fill, plus two. */
const SETTLE_FRAMES = 6;

export function retimeAttacks(frames: readonly RawFrame[], onsets: readonly Onset[]): Onset[] {
  const { rmsSound, rmsQuiet } = DEFAULT_ONSET_CONFIG;
  return onsets.map((o) => {
    if (o.cue !== "attack") return o;
    const i = frames.findIndex((f) => f.beat === o.beat);
    if (i < 0) return o;
    let settled = frames[i].rms;
    for (let j = i + 1; j <= i + SETTLE_FRAMES && j < frames.length; j++) settled = Math.max(settled, frames[j].rms);
    const level = Math.min(rmsSound, Math.max(ATTACK_LEVEL_RATIO * settled, rmsQuiet));
    let j = i;
    while (j > 0 && frames[j - 1].rms >= level) j--;
    return { ...o, beat: frames[j].beat };
  });
}
