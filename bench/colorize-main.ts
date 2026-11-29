/**
 * Standalone benchmark: what `colorizeInternalLinkSuggestions` adds to one
 * suggestion pass. Same harness conventions as bench/main.ts (p50/p95/max over
 * BENCH_N runs, warmup first, --expose-gc via bench/colorize-run.mjs), but it
 * does not touch the main suite's results. Writes bench/results/latest-colorize.md.
 */
import fs from "node:fs";
import path from "node:path";
import { buildInternalLinkSuggestionColors } from "../src/provider/internal-link-suggestion-colors";
import {
  colorizeScenarios,
  makeBrokenPeer,
  makeHealthyPeer,
  makeWords,
  type ColorizeScenario,
} from "./scenarios/colorize";

const DEFAULT_N = 30;
const DEFAULT_WARMUP = 20;

function readInt(name: string, fallback: number): number {
  const raw = process.env[name];
  const parsed = raw === undefined ? NaN : Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const i = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[i];
}

/** Per-pass peer member calls for one healthy/broken pass (fresh mock each time). */
function passCallCounts(
  n: number,
  broken: boolean,
): {
  kind: string;
  words: number;
  getColorForLinkText: number;
  getTargetColorMap: number;
  getTextColorMap: number;
  getVersion: number;
  getColorRevision: number;
} {
  const words = makeWords(n);
  const peer = broken ? makeBrokenPeer() : makeHealthyPeer(words);
  const app = { plugins: { plugins: { "link-colorer": peer } } };
  buildInternalLinkSuggestionColors(app, words, { enabled: true });
  return {
    kind: broken ? "broken (getters throw)" : "healthy (20% misses)",
    words: n,
    getColorForLinkText: peer.calls.exact,
    getTargetColorMap: peer.calls.target,
    getTextColorMap: peer.calls.textMap,
    getVersion: peer.calls.version,
    getColorRevision: peer.calls.revision,
  };
}

function main(): void {
  const measured = readInt("BENCH_N", DEFAULT_N);
  const warmup = readInt("BENCH_WARMUP", DEFAULT_WARMUP);
  const startedAt = new Date();

  const scenarios: ColorizeScenario[] = colorizeScenarios();
  const rows: Array<{
    name: string;
    words?: number;
    p50: number;
    p95: number;
    max: number;
  }> = [];

  for (const sc of scenarios) {
    for (let i = 0; i < warmup; i++) {
      sc.run();
    }
    const times: number[] = [];
    for (let i = 0; i < measured; i++) {
      times.push(sc.run());
    }
    const sorted = [...times].sort((a, b) => a - b);
    rows.push({
      name: sc.name,
      words: sc.words,
      p50: pct(sorted, 50),
      p95: pct(sorted, 95),
      max: sorted[sorted.length - 1] ?? 0,
    });
    if (global.gc !== undefined) {
      global.gc();
    }
  }

  const usPerWord = (row: { p50: number; words?: number }): string =>
    row.words === undefined ? "-" : ((row.p50 * 1000) / row.words).toFixed(3);

  const lines: string[] = [];
  lines.push("# Benchmark results — colorize internal-link suggestions");
  lines.push("");
  lines.push(`- Date: ${startedAt.toISOString()}`);
  lines.push(
    `- Node: ${process.version} (${process.platform}/${process.arch})`,
  );
  lines.push(`- Iterations per scenario N: ${measured} (warmup ${warmup})`);
  lines.push("");
  lines.push(
    "All numbers are the wall-clock time of ONE suggestion pass (timed region)," +
      " including the per-pass `detectOptionalApis` read the wiring performs when" +
      " the setting is on. `setting off` rows must not touch the app at all.",
  );
  lines.push("");
  lines.push("| Scenario | p50 ms | p95 ms | max ms | µs/word (p50) |");
  lines.push("|---|---:|---:|---:|---:|");
  for (const row of rows) {
    lines.push(
      `| ${row.name} | ${row.p50.toFixed(3)} | ${row.p95.toFixed(3)} | ${row.max.toFixed(3)} | ${usPerWord(row)} |`,
    );
  }
  lines.push("");
  lines.push(
    "### Per-pass peer member calls (instrumentation, fresh mock per row)",
  );
  lines.push("");
  lines.push(
    "| Words | peer | getColorForLinkText | getTargetColorMap | getTextColorMap | getVersion | getColorRevision |",
  );
  lines.push("|---:|---|---:|---:|---:|---:|---:|");
  const counts = [
    passCallCounts(50, false),
    passCallCounts(2000, false),
    passCallCounts(50, true),
  ];
  for (const c of counts) {
    lines.push(
      `| ${c.words} | ${c.kind} | ${c.getColorForLinkText} | ${c.getTargetColorMap} | ${c.getTextColorMap} | ${c.getVersion} | ${c.getColorRevision} |`,
    );
  }
  lines.push("");

  const md = lines.join("\n");
  console.log(md);

  const resultsDir = path.join(process.cwd(), "bench", "results");
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(
    path.join(resultsDir, "latest-colorize.json"),
    JSON.stringify(
      {
        date: startedAt.toISOString(),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        n: measured,
        warmup,
        rows,
        passCallCounts: counts,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(resultsDir, "latest-colorize.md"), `${md}\n`);
}

main();
