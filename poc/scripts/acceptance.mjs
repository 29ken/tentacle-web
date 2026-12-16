#!/usr/bin/env node
/**
 * Tentacle Web — proof-of-concept acceptance test.
 *
 * Drives the BUILT app (dist/) in a brand-new Chromium profile, with every request to
 * any other origin blocked, through the ten-step sequence:
 *
 *   1  open in a fresh browser          6  finish the take (simulated mic, real violin)
 *   2  enter without authentication     7  local Performance Report is generated
 *   3  select a preprocessed piece      8  results are saved locally
 *   4  its notation renders             9  reload: results are still there
 *   5  playback + mic grading start    10  no backend / external request attempted
 *
 * Usage (from the repo root, after `npm run build`):
 *   node poc/scripts/acceptance.mjs [--name minuet] [--piece "Minuet in G major"]
 *        [--take poc/audio/minuet.wav] [--first-onset 2197.3] [--bpm 120] [--count-in 3]
 *        [--bleed 0.25] [--dist dist] [--no-shots] [--headed] [--viewport 390x844]
 *        [--fixture] [--player-offset 0]
 *
 * Writes poc/findings/runs/<name>.json (criteria, scores, per-note live results, network
 * log) and, unless --no-shots, poc/screenshots/<name>-NN-*.png. Exit code 0 = all pass.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchFresh, serveStatic, storageSnapshot, wavPcmBase64 } from "./lib/harness.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const cfg = {
  name: opt("name", "minuet"),
  piece: opt("piece", "Minuet in G major"),
  take: resolve(ROOT, opt("take", "poc/audio/minuet.wav")),
  firstOnsetMs: Number(opt("first-onset", "2197.3")),
  bpm: Number(opt("bpm", "120")),
  countIn: Number(opt("count-in", "3")),
  bleed: Number(opt("bleed", "0.25")),
  playerOffsetMs: Number(opt("player-offset", "0")),
  dist: resolve(ROOT, opt("dist", "dist")),
  shots: !flag("no-shots"),
  headed: flag("headed"),
  viewport: opt("viewport", "390x844"),
  maxTakeSec: Number(opt("max-take-sec", "240")),
  // --fixture: a short test exercise rather than a real piece (a 2-note sheet cannot
  // meet the "looks like a real page of music" thresholds the main run is held to).
  minNotes: flag("fixture") ? 2 : 20,
  minHeat: flag("fixture") ? 0 : 4,
};
const [vw, vh] = cfg.viewport.split("x").map(Number);
const SHOTS = resolve(ROOT, "poc/screenshots");
const RUNS = resolve(ROOT, "poc/findings/runs");

const criteria = [];
const record = (id, title, pass, evidence) => {
  criteria.push({ id, title, pass: Boolean(pass), evidence });
  console.log(`${pass ? "PASS" : "FAIL"}  ${String(id).padStart(2)}  ${title}${evidence ? `  — ${evidence}` : ""}`);
};
let shotNo = 0;
const shots = [];

async function main() {
  await mkdir(SHOTS, { recursive: true });
  await mkdir(RUNS, { recursive: true });
  const server = await serveStatic(cfg.dist);
  const { browser, page, net } = await launchFresh(server.url, {
    headless: !cfg.headed,
    viewport: { width: vw, height: vh },
    takePcmBase64: await wavPcmBase64(cfg.take),
    sim: {
      countInBeats: cfg.countIn,
      bpm: cfg.bpm,
      firstOnsetMs: cfg.firstOnsetMs,
      clickBleedGain: cfg.bleed,
      playerOffsetMs: cfg.playerOffsetMs,
    },
  });
  const shot = async (label, fullPage = false) => {
    if (!cfg.shots) return;
    shotNo += 1;
    const file = `${cfg.name}-${String(shotNo).padStart(2, "0")}-${label}.png`;
    await page.screenshot({ path: resolve(SHOTS, file), fullPage });
    shots.push(file);
  };
  const bodyText = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");
  /** Click a control that may sit behind auto-hidden chrome: tap the sheet to bring it back. */
  const clickRevealing = async (locator, tapAt) => {
    for (let i = 0; i < 6; i++) {
      try {
        await locator.click({ timeout: 1500 });
        return true;
      } catch {
        await page.mouse.click(tapAt[0], tapAt[1]);
        await page.waitForTimeout(500);
      }
    }
    return false;
  };
  const result = { config: { ...cfg, take: cfg.take.replace(ROOT + "/", "") }, criteria, shots };

  try {
    // ---- 1. fresh browser ------------------------------------------------------
    await page.addInitScript(() => {
      // Runs before the app on every navigation: what the profile held at that moment.
      window.__storageAtStart = { ls: localStorage.length };
    });
    await page.goto(server.url + "/", { waitUntil: "load" });
    const atStart = await page.evaluate(async () => ({
      ls: window.__storageAtStart.ls,
      sw: "serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0,
    }));
    await shot("boot");
    // The intro plays for a first launch; wait for the app shell underneath it.
    await page.locator('[data-tab="home"]').waitFor({ state: "visible", timeout: 20_000 });
    record(1, "Open the application in a fresh browser", atStart.ls === 0 && atStart.sw === 0,
      `new profile: localStorage ${atStart.ls} keys, ${atStart.sw} service workers at first load`);

    // ---- 2. no authentication ----------------------------------------------------
    // The only first-run question is a local reading preference.
    const usePrefs = page.getByRole("button", { name: "Use these" });
    await usePrefs.waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
    if (await usePrefs.count()) {
      await page.waitForTimeout(600);
      await shot("first-run-prefs");
      await usePrefs.click();
    }
    await page.waitForTimeout(cfg.shots ? 6500 : 800); // let the first-launch intro finish fading
    await shot("home");
    const homeText = await bodyText();
    const tabs = await page.locator("nav.bottom-nav button").evaluateAll((bs) => bs.map((b) => b.dataset.tab));
    const authUi =
      /sign in|sign up|create (an )?account|log in|password/i.test(homeText) ||
      (await page.locator('input[type="password"], input[type="email"]').count()) > 0;
    record(2, "Enter without authentication", !authUi && tabs.includes("home") && !tabs.includes("community"),
      `landed on Home; tabs: ${tabs.join(", ")}; no sign-in prompt or credential field on screen`);

    // ---- 3. select a preprocessed piece -------------------------------------------
    await page.locator('[data-tab="library"]').click();
    const tile = page.locator(".lib-tile", { hasText: cfg.piece });
    await tile.first().waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForTimeout(1500); // let the cover engrave for the screenshot
    await shot("library");
    await tile.first().locator("button").first().click();
    const reader = page.getByRole("dialog", { name: "Sheet music reader" });
    await reader.waitFor({ state: "visible", timeout: 20_000 });
    record(3, "Select a preprocessed real piece", true, `"${cfg.piece}" opened from the Library`);

    // ---- 4. notation renders -------------------------------------------------------
    await reader.locator("svg[id^=osmdSvgPage]").first().waitFor({ state: "visible", timeout: 30_000 });
    await page.waitForTimeout(1200);
    const engraved = await reader.evaluate((el) => ({
      pages: el.querySelectorAll("svg[id^=osmdSvgPage]").length,
      notes: el.querySelectorAll("g.vf-stavenote").length,
      staves: el.querySelectorAll("g.vf-stave").length,
    }));
    await shot("reader-notation");
    record(4, "Render its notation", engraved.notes >= cfg.minNotes,
      `OSMD engraved ${engraved.notes} note groups on ${engraved.staves} staves (${engraved.pages} page(s) in view)`);

    // ---- 5. start playback + microphone grading -------------------------------------
    await clickRevealing(reader.getByRole("button", { name: /Play along/ }), [vw / 2, vh * 0.36]);
    const stage = page.locator('[role=dialog][aria-modal="true"]').filter({ has: page.getByRole("button", { name: "Play live" }) });
    await stage.first().waitFor({ state: "visible", timeout: 20_000 });
    await page.mouse.click(vw / 2, vh * 0.5); // make sure the stage bar is up for the picture
    await page.waitForTimeout(600);
    await shot("stage-ready");
    await page.evaluate(() => window.__simArm());
    await clickRevealing(stage.first().getByRole("button", { name: "Play live" }), [vw / 2, vh * 0.5]);
    // First take in a new browser: the app offers a quick open-string tune check. The
    // simulated player has only the piece to play, so it takes the app's own "Skip".
    const skip = page.getByRole("button", { name: "Skip", exact: true });
    let tuneCheck = false;
    try {
      await skip.waitFor({ state: "visible", timeout: 6000 });
      tuneCheck = true;
      await shot("tune-check");
      await skip.click();
    } catch {
      /* no tune check on this run */
    }
    const stop = page.getByRole("button", { name: "Stop & analyze" });
    await stop.waitFor({ state: "visible", timeout: 20_000 });
    const t0 = Date.now();
    await page.waitForFunction(() => window.__sim.scheduled != null, null, { timeout: 15_000 });
    await page.waitForTimeout(Math.min(9000, (cfg.countIn * 60_000) / cfg.bpm + 7000));
    await shot("playing");
    const mid = await page.evaluate(() => ({
      gum: window.__sim.gumCalls,
      clicks: window.__sim.clicks.length,
      scheduled: window.__sim.scheduled,
      taps: window.__sim.taps,
      appOutputLatencyMs: window.__sim.appCtx ? (window.__sim.appCtx.outputLatency || window.__sim.appCtx.baseLatency || 0) * 1000 : null,
    }));
    const liveLine = (await bodyText()).match(/(\d+)\/(\d+) green/);
    record(5, "Start playback and microphone-based grading",
      mid.gum >= 1 && mid.clicks >= cfg.countIn && liveLine != null && Number(liveLine[2]) > 0,
      `mic opened (${mid.gum} getUserMedia), ${mid.clicks} metronome clicks scheduled, live counter "${liveLine?.[0] ?? "—"}" after ${Math.round((Date.now() - t0) / 1000)} s` +
        (tuneCheck ? "; tune check shown and skipped" : ""));

    // ---- 6. complete the performance -------------------------------------------------
    const reportNote = page.getByTestId("local-report-note");
    await reportNote.waitFor({ state: "visible", timeout: cfg.maxTakeSec * 1000 });
    const tookSec = Math.round((Date.now() - t0) / 1000);
    await page.waitForTimeout(3500); // annotated sheet engraves
    const doneText = await bodyText();
    record(6, "Complete a performance (simulated microphone, real violin recording)",
      !/Stop & analyze/.test(doneText), `run reached its end by itself after ${tookSec} s; recording: ${cfg.take.split("/").pop()}`);

    // ---- 7. local Performance Report ----------------------------------------------------
    const report = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      const big = [...document.querySelectorAll(".score-summary .big-score")].map((e) => e.textContent.trim());
      const cov = [...document.querySelectorAll('[data-testid="measurement-coverage"] li')].map((li) => ({
        status: li.dataset.status,
        text: li.textContent.replace(/\s+/g, " ").trim(),
      }));
      return {
        bigScores: big,
        metrics: [...document.querySelectorAll(".metrics-grid .metric")].map((m) => m.textContent.replace(/\s+/g, " ").trim()),
        recs: [...document.querySelectorAll("ul.recs li")].map((li) => li.textContent.trim()),
        coverage: cov,
        heatCells: document.querySelectorAll('[role="img"][aria-label^="Measure "]').length,
        planItems: document.querySelectorAll(".plan-item").length,
        annotatedNotes: [...document.querySelectorAll("svg[id^=osmdSvgPage]")].reduce((n, s) => n + s.querySelectorAll("g.vf-stavenote").length, 0),
        note: q('[data-testid="local-report-note"]')?.textContent.replace(/\s+/g, " ").trim(),
      };
    });
    result.reportOnScreen = report;
    await shot("report-top");
    await shot("report-full", true);
    const overallShown = Number(report.bigScores[0]);
    record(7, "Generate a local Performance Report",
      Number.isFinite(overallShown) && report.coverage.length >= 6 && report.heatCells >= cfg.minHeat,
      `overall ${report.bigScores[0]}; ${report.metrics.length} metric tiles; ${report.recs.length} recommendations; ` +
        `${report.heatCells}-measure heatmap; ${report.planItems} practice-plan bars; ${report.coverage.length} coverage rows ` +
        `(${report.coverage.filter((c) => c.status === "measured").length} measured, ${report.coverage.filter((c) => c.status === "approximate").length} estimate, ${report.coverage.filter((c) => c.status === "unavailable").length} not measured)`);

    // The take's own frame log, for the offline comparison (the done screen's "rhythm data" link).
    try {
      const link = page.locator("button.linklike", { hasText: "rhythm data" });
      if (await link.count()) {
        const [dl] = await Promise.all([
          page.waitForEvent("download", { timeout: 8000 }),
          link.first().evaluate((b) => b.click()),
        ]);
        await dl.saveAs(resolve(RUNS, `${cfg.name}.bundle.json`));
        result.bundle = `${cfg.name}.bundle.json`;
      }
    } catch (e) {
      result.bundleError = String(e && e.message).split("\n")[0]; // optional evidence only
    }

    // ---- 8. saved locally ------------------------------------------------------------------
    const readSaved = () =>
      page.evaluate(async () => {
        const runs = JSON.parse(localStorage.getItem("tentacle.history.v1") || "[]");
        const list = Array.isArray(runs) ? runs : runs.runs || [];
        const archived = await new Promise((res) => {
          const open = indexedDB.open("tentacle-history");
          open.onerror = () => res(-1);
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("runs")) return res(-2);
            const c = db.transaction("runs").objectStore("runs").count();
            c.onsuccess = () => res(c.result);
            c.onerror = () => res(-3);
          };
        });
        return { runs: list, archived };
      });
    const saved = await readSaved();
    const run = saved.runs[0];
    result.savedRun = run;
    const savedOk =
      !!run && run.kind === "live" && Math.abs(run.overall - overallShown) < 0.06 &&
      (run.detail?.notes?.length ?? 0) > 0 && !!run.detail?.analysis && (run.detail?.coverage?.length ?? 0) > 0;
    record(8, "Save the results locally", savedOk,
      run
        ? `localStorage tentacle.history.v1: run "${run.title}" overall ${run.overall} / pitch ${run.pitch} / rhythm ${run.rhythm}, ` +
          `${run.detail?.notes?.length ?? 0} notes + analysis + coverage; IndexedDB tentacle-history: ${saved.archived} archived run(s)`
        : "no run in history");

    result.sim = await page.evaluate(() => ({ log: window.__sim.log, scheduled: window.__sim.scheduled, taps: window.__sim.taps }));
    result.sim.appOutputLatencyMsMidTake = mid.appOutputLatencyMs;

    // ---- 9. reload and confirm persistence ----------------------------------------------------
    await page.reload({ waitUntil: "load" });
    await page.locator('[data-tab="home"]').waitFor({ state: "visible", timeout: 20_000 });
    const afterReload = await page.evaluate(() => window.__storageAtStart.ls);
    await page.waitForTimeout(8000); // the intro plays again on a cold start
    await page.locator('[data-tab="account"]').click();
    await page.locator("#acct-tab-history").click();
    await page.waitForTimeout(800);
    await shot("after-reload-history");
    const runRow = page.locator("button.acct-run").first();
    if (!(await runRow.count())) await page.locator("button.acct-piece").first().click();
    await runRow.waitFor({ state: "visible", timeout: 10_000 });
    await runRow.click();
    const detail = page.locator(".history-run-detail");
    await detail.waitFor({ state: "visible", timeout: 10_000 });
    await detail.locator("svg[id^=osmdSvgPage]").first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const reloaded = await detail.evaluate((el) => ({
      big: el.querySelector(".big-score")?.textContent.trim(),
      coverage: el.querySelectorAll('[data-testid="measurement-coverage"] li').length,
      heatCells: el.querySelectorAll('[role="img"][aria-label^="Measure "]').length,
      recs: el.querySelectorAll("ul.recs li").length,
      annotatedNotes: [...el.querySelectorAll("svg[id^=osmdSvgPage]")].reduce((n, s) => n + s.querySelectorAll("g.vf-stavenote").length, 0),
    }));
    result.afterReload = reloaded;
    await detail.scrollIntoViewIfNeeded();
    await shot("after-reload-report");
    await shot("after-reload-report-full", true);
    const saved2 = await readSaved();
    record(9, "Reload the browser and confirm persistence",
      afterReload > 0 && saved2.runs[0]?.id === run?.id && Number(reloaded.big) === Math.round(overallShown) &&
        reloaded.coverage > 0 && reloaded.annotatedNotes > 0,
      `after reload: ${afterReload} localStorage keys present before the app ran; same run id; History shows ${reloaded.big}/100 with ` +
        `${reloaded.recs} recommendations, ${reloaded.heatCells}-measure heatmap, ${reloaded.coverage} coverage rows, annotated sheet (${reloaded.annotatedNotes} note groups)`);

    // ---- 10. no backend / external requests ------------------------------------------------------
    const csp = await page.evaluate(() => window.__cspViolations);
    const origin = new URL(server.url).origin;
    const foreign = net.requests.filter((r) => new URL(r.url).origin !== origin);
    const nonGet = net.requests.filter((r) => r.method !== "GET");
    const serverBad = server.log.filter((e) => e.status !== 200);
    const paths = [...new Set(net.requests.map((r) => new URL(r.url).pathname))];
    result.network = {
      totalRequests: net.requests.length,
      distinctPaths: paths.length,
      paths: paths.map((p) => p.replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/, "-[hash]$1")),
      blockedOtherOrigin: net.blocked,
      foreign,
      nonGet,
      failed: net.failed,
      serverNon200: serverBad,
      websockets: net.websockets,
      cspViolations: csp,
      consoleErrors: net.console,
      pageErrors: net.pageErrors,
    };
    record(10, "No backend or external API request required or attempted",
      net.blocked.length === 0 && foreign.length === 0 && nonGet.length === 0 && net.failed.length === 0 &&
        serverBad.length === 0 && net.websockets.length === 0 && csp.length === 0,
      `${net.requests.length} requests, all same-origin GETs of ${paths.length} static files (every one 200); ` +
        `other-origin attempts: ${net.blocked.length}; non-GET: ${nonGet.length}; failed: ${net.failed.length}; ` +
        `WebSockets: ${net.websockets.length}; CSP violations: ${csp.length}`);

    result.storage = await storageSnapshot(page).then((s) => ({
      localStorageKeys: Object.keys(s.localStorage).sort(),
      localStorageBytes: Object.values(s.localStorage).reduce((n, v) => n + (v?.length ?? 0), 0),
      indexedDB: s.indexedDB,
      caches: s.caches,
    }));
  } catch (e) {
    result.error = String(e && e.stack ? e.stack : e);
    console.error("ABORTED:", result.error.split("\n").slice(0, 6).join("\n"));
    try {
      await shot("ABORTED", true);
      result.textAtAbort = (await bodyText()).slice(0, 1500);
    } catch {
      /* page gone */
    }
  } finally {
    result.pass = criteria.length === 10 && criteria.every((c) => c.pass) && !result.error;
    await writeFile(resolve(RUNS, `${cfg.name}.json`), JSON.stringify(result, null, 1));
    await browser.close();
    await server.close();
  }
  console.log(`\n${result.pass ? "ALL 10 CRITERIA PASS" : "NOT ALL CRITERIA PASSED"}  →  poc/findings/runs/${cfg.name}.json`);
  process.exit(result.pass ? 0 : 1);
}

main();
