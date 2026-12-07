#!/usr/bin/env node
// Standalone runner for bench/position-ranking-main.ts (companion to run.mjs).
// Usage: node bench/position-ranking-run.mjs
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = process.cwd();
const genDir = path.join(root, "bench", ".gen");
fs.mkdirSync(genDir, { recursive: true });

const outfile = path.join(genDir, "position-ranking.cjs");
await esbuild.build({
  entryPoints: [path.join(root, "bench", "position-ranking-main.ts")],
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
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
  cwd: root,
});
process.stdout.write(out);
