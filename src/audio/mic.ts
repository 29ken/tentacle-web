/**
 * Single entry point for opening the microphone, and the one place that decides what
 * to tell the player when it will not open.
 *
 * A browser refuses a microphone in a handful of distinct ways, and each one has a
 * different fix: permission was declined, there is no input device, another program
 * holds it, the page is not on https, or the browser has no microphone API at all.
 * The raw rejections ("Permission denied", "Requested device not found") say none of
 * that to a musician, so every failure leaves here as a {@link MicError} whose message
 * is already the sentence to show. Every screen that listens renders it with
 * `ui/MicNotice`, so the wording is the same wherever the mic is needed.
 */

/** Why the microphone could not be used. */
export type MicProblem =
  /** The player (or a browser/OS policy) declined microphone access for this site. */
  | "denied"
  /** No audio input device is connected, or none satisfies the request. */
  | "missing"
  /** A device exists but could not be read: another app or tab holds it, or it failed. */
  | "busy"
  /** The page is not a secure context (https or localhost), so the API is withheld. */
  | "insecure"
  /** This browser has no microphone API. */
  | "unsupported"
  /** Anything else: the audio engine did not start for a reason we cannot name. */
  | "failed";

export interface MicAdvice {
  /** What is wrong, in a few words. */
  title: string;
  /** What to do about it. */
  body: string;
}

/**
 * The wording for each problem. Whole sentences with no interpolation: the app's live
 * translator matches text exactly (see i18n.ts), so each of these is a dictionary key.
 */
export const MIC_ADVICE: Record<MicProblem, MicAdvice> = {
  denied: {
    title: "Microphone access is blocked",
    body: "Tentacle needs the microphone to hear you play. Allow it for this site from the lock or microphone icon in your browser's address bar, then try again.",
  },
  missing: {
    title: "No microphone found",
    body: "Connect a microphone or headset and check it is chosen as the input in your device's sound settings, then try again.",
  },
  busy: {
    title: "The microphone is busy",
    body: "Another app or browser tab may be using the microphone. Close it, then try again.",
  },
  insecure: {
    title: "The microphone needs a secure connection",
    body: "Browsers only allow the microphone on https pages. Open Tentacle from its https address.",
  },
  unsupported: {
    title: "This browser can't use the microphone",
    body: "Open Tentacle in a current version of Chrome, Edge, Safari or Firefox.",
  },
  failed: {
    title: "The microphone didn't start",
    body: "Check that a microphone is connected and allowed for this site, then try again.",
  },
};

/** The one-line form of a problem: what a screen with room for a single sentence shows. */
export function micMessage(problem: MicProblem): string {
  const a = MIC_ADVICE[problem];
  return `${a.title}. ${a.body}`;
}

/** A microphone failure that already knows what to tell the player. */
export class MicError extends Error {
  readonly problem: MicProblem;
  constructor(problem: MicProblem, options?: { cause?: unknown }) {
    super(micMessage(problem), options);
    this.name = "MicError";
    this.problem = problem;
  }
}

/**
 * Which problem a `getUserMedia` rejection is. The names are the spec's, plus the
 * legacy ones older Chrome, Firefox and Safari builds still throw.
 */
export function classifyMicError(err: unknown): MicProblem {
  if (err instanceof MicError) return err.problem;
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "missing";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "busy";
    default:
      return "failed";
  }
}

/**
 * What to show for an error string a mic-owning hook reported.
 *
 * The hooks keep only the message (`error: string | null`), so the advice is found
 * again from it. A message that is not one of ours — the audio engine failing after the
 * mic itself opened — is still a microphone that did not start as far as the player is
 * concerned: it gets the general advice, with the technical reason kept as `detail` for
 * whoever has to help.
 */
export function describeMicError(message: string): MicAdvice & { problem: MicProblem; detail: string | null } {
  for (const problem of Object.keys(MIC_ADVICE) as MicProblem[]) {
    if (message === micMessage(problem)) return { problem, ...MIC_ADVICE[problem], detail: null };
  }
  return { problem: "failed", ...MIC_ADVICE.failed, detail: message };
}

/**
 * Open the microphone. Rejects with a {@link MicError} — never a bare DOMException — so
 * a caller that shows `err.message` shows something the player can act on.
 *
 * `navigator.mediaDevices` only exists in a secure context; on a plain-http page it is
 * undefined, and calling into it throws "undefined is not an object".
 */
export async function getMicStream(constraints: MediaStreamConstraints): Promise<MediaStream> {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md || typeof md.getUserMedia !== "function") {
    const insecure = typeof window !== "undefined" && window.isSecureContext === false;
    throw new MicError(insecure ? "insecure" : "unsupported");
  }
  try {
    return await md.getUserMedia(constraints);
  } catch (err) {
    throw new MicError(classifyMicError(err), { cause: err });
  }
}
