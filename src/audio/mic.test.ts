import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyMicError,
  describeMicError,
  getMicStream,
  MIC_ADVICE,
  MicError,
  micMessage,
  type MicProblem,
} from "./mic.ts";

/** A rejection shaped like the DOMException a browser throws. */
const domError = (name: string, message = "raw browser text") => Object.assign(new Error(message), { name });

const PROBLEMS = Object.keys(MIC_ADVICE) as MicProblem[];

/** Every language the app offers besides English (see i18n.ts). */
const DICTS = import.meta.glob<{ default: Record<string, string> }>("../i18n-dict/*.ts", { eager: true });

afterEach(() => vi.unstubAllGlobals());

describe("classifyMicError", () => {
  it.each([
    ["NotAllowedError", "denied"],
    ["PermissionDeniedError", "denied"],
    ["SecurityError", "denied"],
    ["NotFoundError", "missing"],
    ["DevicesNotFoundError", "missing"],
    ["OverconstrainedError", "missing"],
    ["NotReadableError", "busy"],
    ["TrackStartError", "busy"],
    ["AbortError", "busy"],
    ["TypeError", "failed"],
  ])("%s is %s", (name, problem) => {
    expect(classifyMicError(domError(name))).toBe(problem);
  });

  it("treats anything unrecognisable as a general failure", () => {
    expect(classifyMicError("boom")).toBe("failed");
    expect(classifyMicError(null)).toBe("failed");
    expect(classifyMicError(undefined)).toBe("failed");
  });

  it("keeps the problem of an error it already classified", () => {
    expect(classifyMicError(new MicError("missing"))).toBe("missing");
  });
});

describe("the wording", () => {
  it("has a distinct title and instruction for every problem", () => {
    const messages = PROBLEMS.map(micMessage);
    expect(new Set(messages).size).toBe(PROBLEMS.length);
    for (const p of PROBLEMS) {
      expect(MIC_ADVICE[p].title.length).toBeGreaterThan(0);
      expect(MIC_ADVICE[p].body.length).toBeGreaterThan(0);
    }
  });

  it("never shows the browser's raw text for a refusal it understands", () => {
    const err = new MicError(classifyMicError(domError("NotAllowedError", "Permission denied")));
    expect(err.message).not.toContain("Permission denied");
    expect(err.message).toBe(micMessage("denied"));
  });

  it("finds the advice again from the message a hook kept", () => {
    for (const p of PROBLEMS) {
      const d = describeMicError(micMessage(p));
      expect(d.problem).toBe(p);
      expect(d.title).toBe(MIC_ADVICE[p].title);
      expect(d.detail).toBeNull();
    }
  });

  it("gives general advice, and keeps the reason, for a failure that is not the microphone's", () => {
    const d = describeMicError("Unable to load a worklet's module.");
    expect(d.problem).toBe("failed");
    expect(d.title).toBe(MIC_ADVICE.failed.title);
    expect(d.detail).toBe("Unable to load a worklet's module.");
  });
});

describe("getMicStream", () => {
  const stubMedia = (getUserMedia: unknown, secure = true) => {
    vi.stubGlobal("navigator", { mediaDevices: getUserMedia === undefined ? undefined : { getUserMedia } });
    vi.stubGlobal("window", { isSecureContext: secure });
  };

  it("returns the stream when the browser grants it", async () => {
    const stream = { id: "s" };
    stubMedia(async () => stream);
    await expect(getMicStream({ audio: true })).resolves.toBe(stream);
  });

  it.each([
    ["NotAllowedError", "denied"],
    ["NotFoundError", "missing"],
    ["NotReadableError", "busy"],
  ] as const)("turns a %s rejection into a MicError (%s)", async (name, problem) => {
    const raw = domError(name);
    stubMedia(async () => {
      throw raw;
    });
    const err = await getMicStream({ audio: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MicError);
    expect((err as MicError).problem).toBe(problem);
    expect((err as MicError).message).toBe(micMessage(problem));
    expect((err as MicError).cause).toBe(raw);
  });

  it("says the page is not secure when the microphone API is withheld on http", async () => {
    stubMedia(undefined, false);
    await expect(getMicStream({ audio: true })).rejects.toMatchObject({ problem: "insecure" });
  });

  it("says the browser is unsupported when a secure page has no microphone API", async () => {
    stubMedia(undefined, true);
    await expect(getMicStream({ audio: true })).rejects.toMatchObject({ problem: "unsupported" });
  });
});

describe("translations", () => {
  // The live translator matches on-screen text exactly, so rewording a message here
  // without its dictionary entries silently turns it English-only in eight languages.
  it("has every title and instruction in every language", () => {
    const files = Object.keys(DICTS);
    expect(files.length).toBe(8);
    for (const file of files) {
      const dict = DICTS[file].default;
      for (const p of PROBLEMS) {
        expect(dict[MIC_ADVICE[p].title], `${file}: ${MIC_ADVICE[p].title}`).toBeTruthy();
        expect(dict[MIC_ADVICE[p].body], `${file}: ${MIC_ADVICE[p].body}`).toBeTruthy();
      }
    }
  });
});
