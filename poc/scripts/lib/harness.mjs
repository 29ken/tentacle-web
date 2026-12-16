/**
 * Shared harness for the Tentacle Web proof-of-concept tests.
 *
 *  - serveStatic(dir)      a dependency-free static file server for the built app. It
 *                          serves files and nothing else: there is no API behind it, so
 *                          anything the app needs must already be a static asset.
 *  - launchFresh(...)      a brand-new Chromium profile (empty cache, storage, cookies)
 *                          with every non-same-origin request BLOCKED and logged, and
 *                          every Content-Security-Policy violation recorded.
 *  - simulated microphone  `getUserMedia` is replaced by a Web Audio stream that plays a
 *                          real violin recording. Everything downstream of it is the
 *                          app's own, untouched code: MediaRecorder, AudioContext,
 *                          the pitch worklet, the detector, the live grader.
 *
 * The simulated player behaves like a person: it listens for the app's first count-in
 * click and comes in on beat one. Nothing in the app is told that it is under test.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".musicxml": "application/vnd.recordare.musicxml+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ico": "image/x-icon",
};

/** Serve `dir` on 127.0.0.1. Returns { url, close, log } — log is every request seen. */
export async function serveStatic(dir, port = 0) {
  const root = resolve(dir);
  const log = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const entry = { method: req.method, path: url.pathname, status: 0 };
    log.push(entry);
    const send = (status, body, type) => {
      entry.status = status;
      res.writeHead(status, { "Content-Type": type ?? "text/plain", "Cache-Control": "no-store" });
      res.end(body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "static files only");
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith("/")) rel += "index.html";
    const file = normalize(join(root, rel));
    if (!file.startsWith(root)) return send(403, "forbidden");
    try {
      const s = await stat(file);
      if (!s.isFile()) return send(404, "not found");
      const body = await readFile(file);
      send(200, req.method === "HEAD" ? "" : body, MIME[extname(file).toLowerCase()] ?? "application/octet-stream");
    } catch {
      // Deliberately NO single-page-app fallback: a request for a path that is not a
      // built file is a request the app should not be making, and must show as a 404.
      send(404, "not found");
    }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const { port: bound } = server.address();
  return {
    url: `http://127.0.0.1:${bound}`,
    log,
    close: () => new Promise((r) => server.close(r)),
  };
}

/**
 * The page-side half of the simulated microphone. Runs before any app code.
 * `cfg`: { countInBeats, bpm, firstOnsetMs, clickBleedGain, playerOffsetMs }
 *   firstOnsetMs     where the first note starts inside the recording
 *   clickBleedGain   how much of the app's speaker output the mic hears
 *                    (0 = headphones; ~0.25 = laptop speakers next to the mic)
 *   playerOffsetMs   deliberate early(-)/late(+) entry, for timing experiments
 *   prerollMs        how much of the recording before its first note is played (300)
 */
function fakeMicInit(cfg) {
  const state = {
    cfg,
    micCtx: null, // the "microphone": everything the app hears is mixed here
    playerCtx: null, // the violinist: plays the recording
    bus: null,
    buffer: null,
    source: null,
    armed: false,
    scheduled: null,
    gumCalls: 0,
    clicks: [],
    taps: 0,
    log: [],
  };
  window.__sim = state;
  window.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (e) => {
    window.__cspViolations.push({
      directive: e.violatedDirective,
      blocked: e.blockedURI,
      source: e.sourceFile,
      line: e.lineNumber,
    });
  });

  // Headless Chromium has no share sheet: let "save or share" fall through to a plain
  // download, which the test can collect as evidence (the take's frame log).
  try {
    delete Navigator.prototype.share;
    delete Navigator.prototype.canShare;
  } catch {
    /* not configurable here — the export is optional evidence */
  }

  const origConnect = AudioNode.prototype.connect;
  const tapped = new WeakMap(); // app AudioContext -> its "speaker" tap
  const pendingSpeakers = [];

  /** Route a copy of whatever the app sends to its speakers into the microphone, the
   *  way a laptop's speakers bleed into its mic. This is what lets the app measure its
   *  own clock from the count-in clicks (onsets.ts measureClickOffsetMs). */
  function tapSpeaker(node, ctx) {
    if (!(state.cfg.clickBleedGain > 0)) return;
    if (!state.micCtx) {
      pendingSpeakers.push([node, ctx]);
      return;
    }
    let tap = tapped.get(ctx);
    if (!tap) {
      tap = ctx.createMediaStreamDestination();
      const into = state.micCtx.createMediaStreamSource(tap.stream);
      const g = state.micCtx.createGain();
      g.gain.value = state.cfg.clickBleedGain;
      // A real speaker sounds one output latency after the audio is rendered. The tap
      // copies it at render time, so the copy waits that long before it reaches the mic
      // (set when the run is armed — the context only knows its latency once running).
      const wait = state.micCtx.createDelay(1);
      wait.delayTime.value = 0;
      origConnect.call(into, g);
      origConnect.call(g, wait);
      origConnect.call(wait, state.bus);
      tap.__wait = wait;
      tapped.set(ctx, tap);
      state.taps += 1;
    }
    origConnect.call(node, tap);
  }

  AudioNode.prototype.connect = function (dest, ...rest) {
    const out = origConnect.call(this, dest, ...rest);
    try {
      const ctx = this.context;
      if (ctx !== state.micCtx && ctx !== state.playerCtx && dest === ctx.destination) tapSpeaker(this, ctx);
    } catch (e) {
      state.log.push(`tap error: ${e && e.message}`);
    }
    return out;
  };

  async function ensureMic() {
    if (state.micCtx) return;
    const mic = new AudioContext({ sampleRate: 48000 });
    const player = new AudioContext({ sampleRate: 48000 });
    state.micCtx = mic;
    state.playerCtx = player;
    state.bus = mic.createGain();
    // The violin reaches the mic through the same kind of hop the speaker bleed does
    // (context -> MediaStream -> context), so the two stay aligned with each other.
    const playerOut = player.createMediaStreamDestination();
    state.playerOut = playerOut;
    origConnect.call(mic.createMediaStreamSource(playerOut.stream), state.bus);
    // The recording arrives as raw 16-bit PCM from the test runner (no fetch: the
    // page's own CSP forbids any request the app itself would not make).
    const b64 = await window.__simTakePcm();
    const bin = atob(b64);
    const n = bin.length >> 1;
    const buf = player.createBuffer(1, n, 48000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v & 0x8000) v -= 0x10000;
      ch[i] = v / 32768;
    }
    state.buffer = buf;
    state.log.push(`take loaded: ${(n / 48000).toFixed(2)} s`);
    for (const [node, ctx] of pendingSpeakers.splice(0)) tapSpeaker(node, ctx);
  }

  const md = navigator.mediaDevices;
  md.getUserMedia = async (constraints) => {
    if (!constraints || !constraints.audio) throw new DOMException("no camera in this test", "NotFoundError");
    await ensureMic();
    if (state.micCtx.state !== "running") await state.micCtx.resume();
    if (state.playerCtx.state !== "running") await state.playerCtx.resume();
    state.gumCalls += 1;
    // A fresh destination per call: the app stops its tracks when a run ends, and a
    // stopped track never comes back.
    const dest = state.micCtx.createMediaStreamDestination();
    origConnect.call(state.bus, dest);
    state.log.push(`getUserMedia #${state.gumCalls} ${JSON.stringify(constraints.audio)}`);
    return dest.stream;
  };
  if (navigator.permissions && navigator.permissions.query) {
    const orig = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (d) =>
      d && d.name === "microphone" ? Promise.resolve({ state: "granted", onchange: null }) : orig(d);
  }

  /** The test runner calls this just before pressing Play. */
  window.__simArm = () => {
    state.armed = true;
    state.scheduled = null;
    state.pending = false;
    state.clicks = [];
  };

  // Listen for the metronome, as a player would. The app's click is a short
  // OscillatorNode burst; the first one after arming is count-in beat one.
  const origStart = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (when) {
    try {
      const ctx = this.context;
      if (state.armed && ctx !== state.micCtx && ctx !== state.playerCtx && this.type === "square") {
        const at = when == null ? ctx.currentTime : Math.max(when, ctx.currentTime);
        const perf = performance.now() + (at - ctx.currentTime) * 1000;
        state.clicks.push(perf);
        if (!state.pending && state.buffer) {
          state.pending = true;
          state.appCtx = ctx;
          const beatMs = 60000 / state.cfg.bpm;
          // Beat one of the piece, as the click track defines it.
          const beatZeroPerf = perf + state.cfg.countInBeats * beatMs;
          // The recording is cut in a little before its first note (prerollMs): whatever
          // came earlier on the tape (room noise, the player getting ready) is not part
          // of the take, and would otherwise sit on top of the app's count-in clicks.
          const prerollMs = Math.min(state.cfg.prerollMs, state.cfg.firstOnsetMs);
          // Decide the entry shortly before it happens, not now: an AudioContext only
          // reports its real output latency once it has been playing for a moment, and
          // the app reads that same settled value for its grading clock.
          const decideAt = beatZeroPerf - prerollMs - 250;
          setTimeout(() => {
            try {
              const outputLatencyMs = (ctx.outputLatency || ctx.baseLatency || 0) * 1000;
              // The player comes in WITH the click they hear, and they hear it one
              // output latency after it is rendered — through headphones or a speaker.
              // (With clickBleedGain > 0 the mic hears that same delayed click too.)
              const tap = tapped.get(ctx);
              if (tap) tap.__wait.delayTime.value = Math.min(1, outputLatencyMs / 1000);
              const firstNotePerf = beatZeroPerf + outputLatencyMs + state.cfg.playerOffsetMs;
              const startPerf = firstNotePerf - prerollMs;
              const delaySec = Math.max(0, (startPerf - performance.now()) / 1000);
              const src = state.playerCtx.createBufferSource();
              src.buffer = state.buffer;
              origConnect.call(src, state.playerOut);
              src.start(state.playerCtx.currentTime + delaySec, (state.cfg.firstOnsetMs - prerollMs) / 1000);
              state.source = src;
              state.scheduled = { beatZeroPerf, outputLatencyMs, firstNotePerf, prerollMs, delaySec };
              state.log.push(
                `player enters: first note in ${Math.round(firstNotePerf - performance.now())} ms; output latency ${outputLatencyMs.toFixed(1)} ms`,
              );
            } catch (e) {
              state.log.push(`sim error: ${e && e.message}`);
            }
          }, Math.max(0, decideAt - performance.now()));
        }
      }
    } catch (e) {
      state.log.push(`sim error: ${e && e.message}`);
    }
    return origStart.apply(this, arguments);
  };

  window.__simStop = () => {
    try {
      state.source && state.source.stop();
    } catch {
      /* already stopped */
    }
    state.source = null;
    state.armed = false;
  };
}

/**
 * Launch a fresh browser profile against `origin`.
 *
 * opts: { headless, viewport, takePcmBase64, sim, recordVideoDir }
 * Returns { browser, context, page, net } where `net` accumulates:
 *   requests[]    every request the page issued (url, method, resourceType)
 *   blocked[]     requests to any other origin — aborted before leaving the machine
 *   failed[]      same-origin requests that did not return 2xx/3xx
 *   websockets[]  any WebSocket the page opened
 *   console[]     console errors/warnings
 */
export async function launchFresh(origin, opts = {}) {
  const browser = await chromium.launch({
    headless: opts.headless ?? true,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-ui-for-media-stream",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });
  // A new context is a new profile: no cache, no storage, no cookies, no service worker.
  const context = await browser.newContext({
    viewport: opts.viewport ?? { width: 390, height: 844 },
    deviceScaleFactor: opts.deviceScaleFactor ?? 2,
    hasTouch: opts.hasTouch ?? false,
    reducedMotion: opts.reducedMotion ?? "no-preference",
    serviceWorkers: "block",
    permissions: ["microphone"],
    ...(opts.recordVideoDir ? { recordVideo: { dir: opts.recordVideoDir, size: opts.viewport } } : {}),
  });
  const net = { requests: [], blocked: [], failed: [], websockets: [], console: [], pageErrors: [] };
  const allowed = new URL(origin).origin;

  await context.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    let sameOrigin = false;
    try {
      sameOrigin = new URL(url).origin === allowed;
    } catch {
      sameOrigin = false;
    }
    if (sameOrigin) return route.continue();
    net.blocked.push({ url, method: req.method(), type: req.resourceType() });
    return route.abort("blockedbyclient");
  });

  const page = await context.newPage();
  page.on("request", (r) => {
    const url = r.url();
    if (url.startsWith("data:") || url.startsWith("blob:")) return;
    net.requests.push({ url, method: r.method(), type: r.resourceType() });
  });
  page.on("response", (r) => {
    const url = r.url();
    if (url.startsWith("data:") || url.startsWith("blob:")) return;
    if (r.status() >= 400) net.failed.push({ url, status: r.status() });
  });
  page.on("websocket", (ws) => net.websockets.push(ws.url()));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") net.console.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => net.pageErrors.push(String(e && e.message)));

  if (opts.takePcmBase64) {
    await page.exposeFunction("__simTakePcm", () => opts.takePcmBase64);
  }
  await page.addInitScript(fakeMicInit, {
    countInBeats: 3,
    bpm: 120,
    firstOnsetMs: 0,
    clickBleedGain: 0.25,
    playerOffsetMs: 0,
    prerollMs: 300,
    ...(opts.sim ?? {}),
  });
  return { browser, context, page, net };
}

/** Read a 16-bit mono 48 kHz WAV and return its PCM payload as base64. */
export async function wavPcmBase64(path) {
  const buf = await readFile(path);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error(`${path}: not a WAV file`);
  }
  let off = 12;
  let fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(off + 8),
        channels: buf.readUInt16LE(off + 10),
        rate: buf.readUInt32LE(off + 12),
        bits: buf.readUInt16LE(off + 22),
      };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.channels !== 1 || fmt.rate !== 48000 || fmt.bits !== 16) {
        throw new Error(`${path}: need 16-bit mono 48 kHz PCM (got ${JSON.stringify(fmt)})`);
      }
      return buf.subarray(off + 8, off + 8 + size).toString("base64");
    }
    off += 8 + size + (size % 2);
  }
  throw new Error(`${path}: no data chunk`);
}

/** Everything the page left in storage — for the persistence check. */
export async function storageSnapshot(page) {
  return page.evaluate(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls[k] = localStorage.getItem(k);
    }
    const dbs = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
    const caches_ = "caches" in window ? await caches.keys() : [];
    return { localStorage: ls, indexedDB: dbs, caches: caches_ };
  });
}
