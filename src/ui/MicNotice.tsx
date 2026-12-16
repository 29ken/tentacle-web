import type { CSSProperties } from "react";
import { describeMicError, micMessage, MIC_ADVICE, type MicProblem } from "../audio/mic.ts";
import { MicOffIcon } from "./icons.tsx";

/** Problems a second attempt cannot fix from inside the page. */
const NO_RETRY: ReadonlySet<MicProblem> = new Set(["insecure", "unsupported"]);

/** True when `message` is one of the microphone messages `audio/mic.ts` produces. */
export function isMicMessage(message: string): boolean {
  return (Object.keys(MIC_ADVICE) as MicProblem[]).some((p) => message === micMessage(p));
}

/**
 * The one warning the app shows when a screen needs the microphone and cannot have it:
 * what is wrong, what to do, and a way to try again without leaving the screen.
 *
 * `error` is the string a mic-owning hook reports (`usePitch().error` and friends).
 * `role="alert"` so a screen reader hears it without hunting for it. Colours are mixed
 * over whatever is behind it, so the same notice reads on a page, a card or the dark
 * performing stage.
 */
export function MicNotice({
  error,
  onRetry,
  compact = false,
  style,
}: {
  error: string | null | undefined;
  /** Opens the microphone again. Omit where the screen's own Start button is the retry. */
  onRetry?: () => void;
  /** Tighter, without the icon: for small floating panels. */
  compact?: boolean;
  style?: CSSProperties;
}) {
  if (!error) return null;
  const { problem, title, body, detail } = describeMicError(error);
  return (
    <div className={compact ? "mic-notice mic-notice-compact" : "mic-notice"} role="alert" style={style}>
      {!compact && (
        <span className="mic-notice-icon" aria-hidden="true">
          <MicOffIcon size={22} />
        </span>
      )}
      <div className="mic-notice-text">
        <strong className="mic-notice-title">{title}</strong>
        <span className="mic-notice-body">{body}</span>
        {detail && <span className="mic-notice-detail mono">{detail}</span>}
      </div>
      {onRetry && !NO_RETRY.has(problem) && (
        <button type="button" className="tonal mic-notice-retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
