#!/usr/bin/env node
// Standalone runner for the colorize benchmark (does not touch bench/main.ts
// results). Same shape as bench/run.mjs: esbuild-bundle, run under node with
// --expose-gc, write bench/results/latest-colorize.{md,json}.
//
// Usage: node bench/colorize-run.mjs
// Env: BENCH_N (measured runs, default 30), BENCH_WARMUP (default 20).
import * as esbuild from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const genDir = path.join(root, "bench", ".gen");
const resultsDir = path.join(root, "bench", "results");
fs.mkdirSync(genDir, { recursive: true });
fs.mkdirSync(resultsDir, { recursive: true });

const outfile = path.join(genDir, "colorize.cjs");
await esbuild.build({
  entryPoints: [path.join(root, "bench", "colorize-main.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile,
  logLevel: "warning",
  alias: { obsidian: path.join(root, "bench", "obsidian-stub.ts") },
  absWorkingDir: root,
});
console.error(`built ${outfile}`);

const out = execFileSync(process.execPath, ["--expose-gc", outfile], {
  env: process.env,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
  cwd: root,
});
process.stdout.write(out);
