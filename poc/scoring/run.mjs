#!/usr/bin/env node
// Bundle one of the TypeScript harness entries with esbuild and run it under plain node.
// The harness imports the app's own scoring modules from src/, so what is measured here
// is the code that ships. Usage: node poc/scoring/run.mjs <entry.ts> [args…]
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [entry, ...args] = process.argv.slice(2);
if (!entry) {
  console.error("usage: node poc/scoring/run.mjs <entry.ts> [args…]");
  process.exit(2);
}
const outfile = resolve(here, ".build", basename(entry).replace(/\.ts$/, ".mjs"));
await build({
  entryPoints: [resolve(here, entry)],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile,
  logLevel: "warning",
  define: { "import.meta.env.BASE_URL": '"/"', "import.meta.env.DEV": "false", "import.meta.env.PROD": "true" },
  loader: { ".json": "json" },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const r = spawnSync(process.execPath, [outfile, ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);
