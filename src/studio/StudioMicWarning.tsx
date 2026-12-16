import { useEffect, useState } from "react";
import { MicNotice } from "../ui/MicNotice.tsx";
import { useStudioSession } from "../state/useStudioSession.ts";
import { useStudioMic } from "./studioMic.ts";

/**
 * Tells a player in the studio that it cannot hear them, and so that the practice clock
 * will pause while they play (see studioMic.ts).
 *
 * `floating` pins it to the bottom of the screen, over whichever of the studio's
 * layouts is up — they are full-height designs with no shared slot for a message — and
 * lets it be put away. Inline (the break screen) it simply sits in the flow.
 */
export function StudioMicWarning({ floating = false }: { floating?: boolean }) {
  const active = useStudioSession((s) => s.session !== null);
  const error = useStudioMic((s) => s.error);
  const retry = useStudioMic((s) => s.retry);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // A dismissal is of THAT message: a different problem later is news again.
  useEffect(() => {
    if (error === null) setDismissed(null);
  }, [error]);

  if (!active || !error || (floating && dismissed === error)) return null;
  const why = (
    <p className="studio-mic-why">
      Until then the practice clock pauses after a minute, even while you play.
    </p>
  );
  if (!floating) {
    return (
      <div className="studio-mic-inline">
        <MicNotice error={error} onRetry={retry} style={{ marginTop: 0 }} />
        {why}
      </div>
    );
  }
  return (
    <div className="studio-mic-float">
      <MicNotice error={error} onRetry={retry} compact />
      <div className="studio-mic-foot">
        {why}
        <button type="button" className="text-btn studio-mic-dismiss" onClick={() => setDismissed(error)}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
