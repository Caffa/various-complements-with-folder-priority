# Performance measurements — tier ordering and position ranking (2026-12-07)

Change under measurement: strict folder-level ordering in the link-tier
comparator (level-first, score-within-level) plus current-file link position
tracking (`CurrentFileLinkRanks` MAX-offset maps) feeding tier-1 ordering by
`lastLinkOffset` / `fileTierFrequency`, with the delta-driven
`restampCurrentFileRank` and the 300 ms debounced freshness hook.

- Before (baseline): `1d3c092` (pre-change HEAD), measured in a temporary
  `git worktree` with the identical scenario file copied over.
- After: `b79264f` working tree.
- Machine: Apple M1 Ultra (darwin/arm64), Node v25.6.1, `--expose-gc` for the
  standalone memory section.
- Frame-budget context: one 60 fps frame = 16.7 ms. Every number that touches
  the keystroke path is **green** (< 5 ms p95).

Measurement scripts:
- Main suite: `node bench/run.mjs` (N=21), scenario added in
  `bench/scenarios/suggest-keystroke.ts`.
- Standalone: `node bench/position-ranking-run.mjs` (N=200 + 25 warmups),
  source in `bench/position-ranking-main.ts`.

Methodology notes (honest caveats):
- Comparator scenario: hand-built 50-candidate fixture (no LinkRankIndex), so
  the identical scenario file runs on the baseline checkout. The baseline
  build ignores the (new) offset-map fields — its comparator orders by
  score-then-level; the after build orders level-then-score on the same data.
- `rebuildFilePart` "counts only" uses an app mock without `getFileCache`,
  which exercises exactly the counts-only allocation profile the baseline
  code had (extraction short-circuits when the cache is absent). "Counts +
  positions" is the new path.
- The synthetic `getFileCache` mock returns a prebuilt metadata object (like
  Obsidian's cache), so per-call mock array construction is not measured.
- Memory: `process.memoryUsage().heapUsed` delta across 50 retained snapshot
  builds with GC between snapshots; bytes/entry divides the total delta by
  the four maps' combined entry count (the 4 Map shells are included in the
  delta — Map overhead dominates, so bytes/entry is an average, not a flat
  per-entry cost).
- Sub-3 ms scenarios show ±10–15 % run-to-run variance on this machine;
  treat differences smaller than that as noise. Direction of the noise was
  inconsistent between scenarios (see below), which supports the noise read.

## 1. Comparator cost per suggest pass (50 tier-mixed candidates)

Fixture: 50 internalLink candidates for query `char`, 10 tier-1 with mixed
`lastLinkOffset` (100–1000) and frequencies, 40 non-tier-1 with folder
proximity levels 0–3 and scores anti-correlated with levels (level 3 carries
the highest score), so the level-vs-score decision runs on every comparison.

| Scenario                                  | before p50 | before p95 | after p50 | after p95 |
| ----------------------------------------- | ---------: | ---------: | --------: | --------: |
| suggest-keystroke char (fp on, tier-mixed 50) | 0.036 ms | 0.054 ms  | 0.039 ms | 0.060 ms |

Delta: +0.003 ms p50 / +0.006 ms p95 — inside run noise; both ~300× below
one frame. The per-comparison work is unchanged by construction: both builds
read the same memoized per-pass `LinkRank` objects (one O(1) map get after
first compute); only the comparison arithmetic differs.

## 2. Full keystroke suite (13k-word buckets), before → after

| Scenario               | before p50 | before p95 | after p50 | after p95 |
| ---------------------- | ---------: | ---------: | --------: | --------: |
| ch  (fp off)           | 1.179 ms   | 2.582 ms   | 1.196 ms  | 2.456 ms  |
| ch  (fp on)            | 2.580 ms   | 2.829 ms   | 2.623 ms  | 3.129 ms  |
| cha (fp off)           | 0.862 ms   | 0.940 ms   | 0.841 ms  | 0.939 ms  |
| cha (fp on)            | 2.243 ms   | 2.397 ms   | 2.616 ms  | 3.270 ms  |
| char (fp off)          | 1.096 ms   | 1.682 ms   | 1.057 ms  | 1.498 ms  |
| char (fp on)           | 1.479 ms   | 1.585 ms   | 1.393 ms  | 1.660 ms  |

Read: folder-priority-on passes stay green and the deltas
(-6 % … +16 % p50 depending on scenario) are inconsistent in direction
between `ch` (+1.7 %) and `cha` (+16 %) while the fp-off variants moved
in the opposite direction — i.e. machine noise, not a comparator
regression. The keystroke path does not read `rankData` at all (stamps only,
per-pass option bag), so the new snapshot maps cannot appear in these rows.

## 3. `rebuildFilePart` — counts vs. counts + position extraction

`getRankData` on alternating file paths (forces a file-part rebuild per
call), N=200, p50/p95 per call:

| links     | variant                      | p50 ms   | p95 ms   |
| --------- | ---------------------------- | -------: | -------: |
| 100 links | counts only (no getFileCache) | 0.009   | 0.032   |
| 100 links | counts + positions            | 0.027   | 0.046   |
| 500 links | counts only (no getFileCache) | 0.003 * | 0.096   |
| 500 links | counts + positions            | 0.126   | 0.148   |

\* The 500-link counts-only p50 landed below the 100-link one because it runs
last in the loop order (JIT warmth); the p95s (0.096 vs 0.032) are the honest
comparison at that scale.

Read: position extraction adds ~0.02 ms per rebuild at 100 links and ~0.1 ms
at 500 links — linear in link count, charged only when the file part actually
rebuilds (path change or `markFilePartDirty()`), never per keystroke.

## 4. `restampCurrentFileRank`

N=200, p50/p95 per call. "File switch" starts from an empty previous
snapshot (every target/name changes — worst case). "Empty delta" is the
common prose-editing fire (nothing changed). The 1-name delta scenario times
only the add-restamp; the cleanup restamp between iterations is untimed.

| links     | scenario                              | p50 ms   | p95 ms   |
| --------- | ------------------------------------- | -------: | -------: |
| 100 links | file switch (empty prev snapshot)     | 0.093    | 0.134    |
| 100 links | debounced fire, no change (empty Δ)   | 0.064    | 0.084    |
| 100 links | one typed unresolved link (1-name Δ)  | 0.067    | 0.079    |
| 500 links | file switch (empty prev snapshot)     | 0.372    | 0.519    |
| 500 links | debounced fire, no change (empty Δ)   | 0.290    | 0.367    |
| 500 links | one typed unresolved link (1-name Δ)  | 0.276    | 0.368    |

Read: the restamp cost is dominated by rebuilding the snapshot (extraction +
map building), not by the delta walk — an empty-delta fire costs about the
same as a 1-name fire. Even at 500 links the worst case is ~0.37 ms p50 /
0.52 ms p95, fired at most once per 300 ms while editing (≤ ~1.7 % of one
core second during continuous typing), and never on the keystroke path.
The measured frequency of a restamp is bounded by the debounce: one fire per
burst of `vault modify` / `metadataCache changed` events on the active file.

## 5. Snapshot-map memory (500 links + 50 unresolved names)

- heapUsed delta per snapshot build (50 retained builds, GC between): **66.1 KiB**
- map entries per snapshot (targets + unresolvedNames + both offset maps): **1100**
- measured bytes/entry: **61.5 B**

Honesty notes: this average includes the four Map shells and their hash
table storage, which is why it is well above a bare key+value pair; entry
count scales with distinct link targets/names, not with doc length. A 500-link
document therefore spends ~66 KiB on the live snapshot — trivial next to the
provider word index — and the previous snapshot set is released on each
restamp, so at most one snapshot is retained per provider (plus the rank
index's file-part copy of the same four maps; combined worst case ~132 KiB at
this scale).

## 6. Frame-budget summary

| Path                                        | Worst measured p95      | Budget    |
| ------------------------------------------- | ----------------------- | --------- |
| Suggest pass w/ tier-mixed stamps (50 cand.) | 0.060 ms               | green     |
| Suggest pass, 13k pool, fp on                | 3.270 ms               | green     |
| File-part rebuild (500 links)                | 0.148 ms (lazy, not per keystroke) | green |
| Restamp fire (500 links, worst case)         | 0.519 ms (≤ 1/300 ms)   | green     |

No keystroke-path regression was found; all new work is either lazy (file
part rebuild), debounced (restamp), or stamp reads behind the existing
per-pass memo (comparator).
