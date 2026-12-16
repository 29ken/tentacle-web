/**
 * Whether the studio can hear the player.
 *
 * The practice clock runs on sound: `useStudioPlayingMonitor` listens for playing and
 * the clock goes on a break after a minute without any. When the microphone cannot be
 * opened the monitor falls back to tool activity alone — which is right for the clock,
 * but silent, so a player who is playing sees "On a break" and cannot tell why. This is
 * where the monitor leaves the reason, for the studio's screens to show (StudioMicWarning).
 */
import { create } from "zustand";
import { MicError, type MicProblem } from "../audio/mic.ts";

/**
 * The refusals worth telling the player about: ones that will not go away by
 * themselves. "busy" and "failed" are left out on purpose — the monitor retries those,
 * and they are what a tab returning to the foreground looks like for a moment.
 */
const LASTING: ReadonlySet<MicProblem> = new Set(["denied", "missing", "insecure", "unsupported"]);

interface StudioMicState {
  /** The message to show (see ui/MicNotice), or null while the studio can hear. */
  error: string | null;
  /** Bumped by `retry`; the monitor restarts when it changes. */
  attempt: number;
  /** Called by the monitor with what a failed open threw. */
  failed: (err: unknown) => void;
  /** Called by the monitor once the microphone is open, and when the session ends. */
  clear: () => void;
  /** The player asked to try the microphone again. */
  retry: () => void;
}

export const useStudioMic = create<StudioMicState>((set, get) => ({
  error: null,
  attempt: 0,
  failed: (err) => {
    const error = err instanceof MicError && LASTING.has(err.problem) ? err.message : null;
    if (get().error !== error) set({ error });
  },
  clear: () => {
    if (get().error !== null) set({ error: null });
  },
  retry: () => set((s) => ({ attempt: s.attempt + 1 })),
}));
