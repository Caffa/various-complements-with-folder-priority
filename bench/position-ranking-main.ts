/**
 * Standalone measurements for current-file position ranking costs (the
 * 2026-12-07 tier-ordering + position-ranking change). Companion to the
 * main suite (bench/run.mjs); run via bench/position-ranking-run.mjs.
 *
 * Covers:
 * - (b) LinkRankIndex file-part rebuild (getRankData on a new path) with the
 *   position extraction active vs. absent (getFileCache missing ≡ the old
 *   counts-only code path), on synthetic docs with 100/500 links.
 * - (c) InternalLinkWordProvider.restampCurrentFileRank on a file switch
 *   (full stamp pass) vs. after a debounced fire with nothing changed
 *   (empty delta — the common prose-editing case) and with a 1-link delta.
 * - (d) process.memoryUsage().heapUsed delta of the snapshot maps for a
 *   500-link document (build + retain, GC between snapshots).
 *
 * Deterministic synthetic data; no fixture files touched.
 */
import { performance } from "node:perf_hooks";
import { AppHelper } from "../src/app-helper";
import { extractCurrentFileLinkRanks } from "../src/model/CurrentFileLinkRanks";
import { InternalLinkWordProvider } from "../src/provider/InternalLinkWordProvider";
import { LinkRankIndex } from "../src/storage/LinkRankIndex";
import { TFile } from "./obsidian-stub";

const ITERATIONS = 200;

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.max(
    0,
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[rank];
}

function aggregate(times: number[]) {
  const s = [...times].sort((a, b) => a - b);
  return { p50: pct(s, 50), p95: pct(s, 95) };
}

function gcIfAvailable() {
  (globalThis as any).gc?.();
}

type SynthDoc = {
  app: any;
  sourcePath: string;
  otherPath: string;
  linkCount: number;
  unresolvedCount: number;
};

function buildSyntheticDoc(
  linkCount: number,
  unresolvedCount: number,
  withCache: boolean,
): SynthDoc {
  const sourcePath = "Novel/A/Chapter.md";
  const otherPath = "Novel/A/Other Chapter.md";
  const files: TFile[] = [];
  const resolvedLinks: Record<string, Record<string, number>> = {
    [sourcePath]: {},
  };
  const unresolvedLinks: Record<string, Record<string, number>> = {
    [sourcePath]: {},
  };
  const cacheLinks: { link: string; offset: number }[] = [];
  for (let i = 0; i < linkCount; i++) {
    const targetPath = `Novel/A/Characters/Char ${i}.md`;
    files.push(
      Object.assign(new TFile(), {
        path: targetPath,
        basename: `Char ${i}`,
        extension: "md",
      }),
    );
    resolvedLinks[sourcePath][targetPath] = 1;
    cacheLinks.push({ link: `Char ${i}`, offset: i * 10 });
  }
  for (let i = 0; i < unresolvedCount; i++) {
    unresolvedLinks[sourcePath][`Ghost ${i}`] = 1;
    cacheLinks.push({ link: `Ghost ${i}`, offset: 100_000 + i * 10 });
  }
  files.push(
    Object.assign(new TFile(), {
      path: sourcePath,
      basename: "Chapter",
      extension: "md",
    }),
    Object.assign(new TFile(), {
      path: otherPath,
      basename: "Other Chapter",
      extension: "md",
    }),
  );
  const byPath = new Map(files.map((f) => [f.path, f]));
  // Prebuilt once, like Obsidian's cached metadata object: the benchmark must
  // not measure per-call mock array construction.
  const cachedMetadata = {
    links: cacheLinks.map((l) => ({
      link: l.link,
      position: { start: { offset: l.offset } },
    })),
  };
  const app: any = {
    vault: {
      getMarkdownFiles: () => files,
      getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
    },
    metadataCache: {
      resolvedLinks,
      unresolvedLinks,
      getFileCache: withCache ? () => cachedMetadata : undefined,
      getFirstLinkpathDest: withCache
        ? (link: string) =>
            link.startsWith("Ghost")
              ? null
              : { path: `Novel/A/Characters/${link}.md` }
        : undefined,
    },
  };
  return { app, sourcePath, otherPath, linkCount, unresolvedCount };
}

function timedIterations(run: () => void, iterations: number): number[] {
  // Warmup: 25 untimed runs for JIT before the timed loop.
  for (let i = 0; i < 25; i++) run();
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const t = performance.now();
    run();
    times.push(performance.now() - t);
  }
  return times;
}

function benchFilePartRebuild() {
  const rows: string[] = [];
  for (const linkCount of [100, 500]) {
    for (const withCache of [false, true]) {
      const doc = buildSyntheticDoc(linkCount, 10, withCache);
      const index = new LinkRankIndex(doc.app);
      index.getRankData(doc.sourcePath, "");
      let flip = false;
      const times = timedIterations(() => {
        flip = !flip;
        index.getRankData(flip ? doc.otherPath : doc.sourcePath, "");
      }, ITERATIONS);
      const agg = aggregate(times);
      rows.push(
        `| ${linkCount} links | ${withCache ? "counts + positions" : "counts only (no getFileCache)"} | ${agg.p50.toFixed(3)} | ${agg.p95.toFixed(3)} |`,
      );
    }
  }
  return rows;
}

function makeProvider(app: any): InternalLinkWordProvider {
  const appHelper = new AppHelper(app);
  const provider = new InternalLinkWordProvider(app, appHelper);
  refreshProviderWords(provider);
  return provider;
}

const REFRESH_OPTION = {
  wordAsInternalLinkAlias: false,
  suppressBasenameWhenAliases: false,
  excludePathPrefixPatterns: [],
  excludePathGlobPatterns: [],
  makeSynonymAboutEmoji: false,
  makeSynonymAboutAccentsDiacritics: false,
  frontMatterKeyForExclusion: "",
  tagsForExclusion: [],
  excludeUnresolvedLinks: false,
};

function refreshProviderWords(provider: InternalLinkWordProvider): void {
  provider.refreshWords(REFRESH_OPTION);
}

/** Rebuild the word index and clear snapshot state (empty prev snapshot). */
function resetProvider(provider: InternalLinkWordProvider): void {
  provider.clearWords();
  refreshProviderWords(provider);
}

function benchRestamp() {
  const rows: string[] = [];
  for (const linkCount of [100, 500]) {
    const doc = buildSyntheticDoc(linkCount, 25, true);
    const provider = makeProvider(doc.app);

    // File switch: previous snapshot is empty, so every target/name changes
    // (worst case: full stamp pass over wordsByPath + bucket scan).
    let times = timedIterations(() => {
      resetProvider(provider);
      provider.restampCurrentFileRank(doc.sourcePath);
    }, ITERATIONS);
    let agg = aggregate(times);
    rows.push(
      `| ${linkCount} links | restamp: file switch (empty prev snapshot) | ${agg.p50.toFixed(3)} | ${agg.p95.toFixed(3)} |`,
    );

    // Debounced fire with nothing changed (delta empty — common prose case).
    provider.restampCurrentFileRank(doc.sourcePath);
    times = timedIterations(() => {
      provider.restampCurrentFileRank(doc.sourcePath);
    }, ITERATIONS);
    agg = aggregate(times);
    rows.push(
      `| ${linkCount} links | restamp: debounced fire, no change (empty delta) | ${agg.p50.toFixed(3)} | ${agg.p95.toFixed(3)} |`,
    );

    // One new unresolved link typed (small delta): only the add-restamp is
    // timed; the cleanup restamp restores state between iterations (untimed).
    const typedTimes: number[] = [];
    let typedName = 0;
    for (let i = 0; i < 25; i++) {
      const name = `Warm ${i}`;
      doc.app.metadataCache.unresolvedLinks[doc.sourcePath][name] = 1;
      provider.restampCurrentFileRank(doc.sourcePath);
      delete doc.app.metadataCache.unresolvedLinks[doc.sourcePath][name];
      provider.restampCurrentFileRank(doc.sourcePath);
    }
    for (let i = 0; i < ITERATIONS; i++) {
      const name = `Fresh ${typedName++}`;
      doc.app.metadataCache.unresolvedLinks[doc.sourcePath][name] = 1;
      const t = performance.now();
      provider.restampCurrentFileRank(doc.sourcePath);
      typedTimes.push(performance.now() - t);
      delete doc.app.metadataCache.unresolvedLinks[doc.sourcePath][name];
      provider.restampCurrentFileRank(doc.sourcePath);
    }
    agg = aggregate(typedTimes);
    rows.push(
      `| ${linkCount} links | restamp: one typed unresolved link (1-name delta) | ${agg.p50.toFixed(3)} | ${agg.p95.toFixed(3)} |`,
    );
  }
  return rows;
}

function benchSnapshotMemory() {
  gcIfAvailable();
  const doc = buildSyntheticDoc(500, 50, true);
  // Warm the code path once.
  extractCurrentFileLinkRanks(doc.app, doc.sourcePath);

  gcIfAvailable();
  const heapBefore = process.memoryUsage().heapUsed;
  const keep: unknown[] = [];
  const ROUNDS = 50;
  for (let i = 0; i < ROUNDS; i++) {
    keep.push(extractCurrentFileLinkRanks(doc.app, doc.sourcePath));
  }
  gcIfAvailable();
  const heapAfter = process.memoryUsage().heapUsed;
  keep.length = 0;

  const totalBytes = (heapAfter - heapBefore) / ROUNDS;
  const snapshot = extractCurrentFileLinkRanks(doc.app, doc.sourcePath);
  const entries =
    snapshot.targets.size +
    snapshot.unresolvedNames.size +
    snapshot.targetOffsets.size +
    snapshot.unresolvedNameOffsets.size;
  return { totalBytes, entries };
}

function main() {
  console.log(
    "## file-part rebuild (getRankData on alternating paths, N=" +
      ITERATIONS +
      ")",
  );
  console.log("| links | extraction | p50 ms | p95 ms |");
  console.log("|---|---|---:|---:|");
  for (const row of benchFilePartRebuild()) console.log(row);
  console.log("");

  console.log("## restampCurrentFileRank (N=" + ITERATIONS + ")");
  console.log("| links | scenario | p50 ms | p95 ms |");
  console.log("|---|---|---:|---:|");
  for (const row of benchRestamp()) console.log(row);
  console.log("");

  const mem = benchSnapshotMemory();
  console.log("## snapshot maps memory (500 links + 50 unresolved names)");
  console.log(
    `- heapUsed delta per snapshot build: ${(mem.totalBytes / 1024).toFixed(1)} KiB`,
  );
  console.log(`- map entries per snapshot: ${mem.entries}`);
  console.log(
    `- measured bytes/entry: ${(mem.totalBytes / mem.entries).toFixed(1)} B`,
  );
}

main();
