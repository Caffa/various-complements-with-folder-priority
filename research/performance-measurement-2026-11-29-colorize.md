# Performance measurement — colorize internal-link suggestions per-pass cost

# Date: 2026-11-29

# Measurement gate for research/color-match-optional-api-plan.md ("added

# suggestion-pass cost < 0.1 ms with peer present", 50-link sample) before

# `colorizeInternalLinkSuggestions` may ever default on.

## Executive Summary

The colorize feature adds, per suggestion pass, **~0.3 µs per word when the peer
answers every word through its exact/target APIs** (which was the intent), and
**~2.5–3 µs per word — or ~1.3 µs × the peer's whole cache-map size — whenever
even one word falls through to cache-key inversion** (which is where the cost
actually lives). CPU profiling attributes ~60% of the healthy-path time to
`findCacheKeySeparator` + `invertColorCacheByLinkText`, i.e. to walking the
peer's entire `getTextColorMap()` once per pass.

| Question                                                       | Measured answer                                      |
| -------------------------------------------------------------- | ---------------------------------------------------- |
| Setting off (default)                                          | 0.000–0.001 ms/pass, flat in N (no-op path)          |
| Setting on, peer absent                                        | ≤0.001 ms/pass (one detection read, silent)          |
| Setting on, peer healthy, all words exact-hit                  | 0.018 ms @ N=50 (0.36 µs/word)                       |
| Setting on, peer healthy, 20% misses answered at target map    | 0.021 ms @ N=50 (0.42 µs/word)                       |
| Setting on, peer healthy, 20% misses fall to cache inversion   | 0.163 ms @ N=50 (3.3 µs/word) — **fails the gate**   |
| Same, but the peer's cache map holds 10k entries (novel vault) | 13.1 ms @ N=50 — **fails by >100×**                  |
| Setting on, peer present but all color getters throw           | 0.025–0.21 ms across N (cheaper than a healthy pass) |

**Verdict vs the plan's gate (≤0.1 ms pass cost with peer present, 50-link
sample): conditional.** The gate passes in the exact/target-hit regime with
headroom (0.018–0.021 ms, 5× under). It fails by ~1.6× when the inversion
fallback runs even with a pass-sized peer map, and fails catastrophically when
the peer's map is vault-sized, because inversion cost is **O(peer map size),
not O(words)** and is paid once per pass regardless of how many words miss.

### Ranked follow-ups (proposals only — nothing implemented in this change)

| Idea                                                                                                                                                                                           | Expected impact                                         | Effort    | Risk                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------- | --------------------------------------------------------------------- |
| **C1. Skip cache-key inversion when `getTargetColorMap` exists** (its keys are the same cleaned link texts as the cache-key tails — inversion can only add entries for texts LC never colored) | 5.5 ms → ~0.6 ms @ N=2000; 13.1 ms → ~0.02 ms @ 10k map | ~5 lines  | Low (last-resort colors disappear for never-colored texts — cosmetic) |
| **C2. If inversion must stay: bound it** (cap entries walked, or skip when map size ≫ words this pass)                                                                                         | 10k-map case → ≤0.1 ms                                  | ~10 lines | Low-medium (incomplete map ⇒ scattered default colors)                |
| **C3. Only invert when a miss actually needs stage 3 more than once per pass** (already the case — cost is the walk itself, not the lookup)                                                    | — (documents why C1/C2 are the real levers)             | —         | —                                                                     |

---

## 1. Method

- Harness: standalone `bench/colorize-run.mjs` → `bench/colorize-main.ts`
  (same conventions as `bench/run.mjs`/`bench/main.ts`: esbuild bundle,
  `node --expose-gc`, nearest-rank p50/p95/max over measured runs, warmup
  first). It writes `bench/results/latest-colorize.md`; the main bench suite is
  untouched (its `bench/results/` artifacts stay theirs).
- Iterations: 20 warmup + 30 measured per scenario (BENCH_N/BENCH_WARMUP
  overridable). Every scenario exercises the real per-pass entry point
  `buildInternalLinkSuggestionColors` **including its `detectOptionalApis`
  read** — the wiring re-detects the peer every pass, so detection is inside
  the timed region for every "setting on" row.
- Word sets: N ∈ {50, 200, 500, 1000, 2000} unique internal-link words,
  deterministic (seeded PRNG): 60% basename words, 15% alias words, 10%
  folder-qualified display texts, 15% phantoms — so the probe chains match the
  production shapes (path-derived editor key first for resolved words,
  display-text only for phantoms).
- Peer mocks (LC-shaped, wrapped by real `detectOptionalApis`):
  - Healthy: deterministic per-cleaned-text colors; ~20% designed exact-misses.
    Where the miss is answered varies per scenario ("full" worst case / "target"
    stage-2 case / "none" best case) because the profile showed the answer
    dominates the cost.
  - Broken: every color getter (and `getVersion`) throws.
  - Oversized: healthy + `getTextColorMap()` padded to ~10,050 entries to model
    a novel vault where LC has colored 10k links.
- The mock answer paths are O(1) Map-lookups. **Numbers are therefore lower
  bounds for the real Link Colorer**: its `getTargetColorMap()` re-inverts its
  own cache per call and `getColorForLinkText` predicts per call.
- LC-side per-call cost is out of scope here (measured separately); this bench
  only quantifies the stub: **wrapped `getColorForLinkText` ≈ 32 ns/call, raw ≈
  35 ns/call** (the `bindFn` wrapper is noise-level: 3.211 ms vs 3.538 ms per
  1e5 calls; run-to-run layout noise exceeds the wrapper delta).

## 2. Scenario matrix (one pass over N unique internal-link words)

Final run: 2026-11-29T07:12:14.779Z, Node v25.6.1 (darwin/arm64), 20 warmup +
30 measured iterations. `frame-budget` uses the house rule (p95: green < 5 ms,
yellow ≤ 16.7 ms, red > 16.7 ms).

| Scenario                                              | p50 ms | p95 ms | µs/word (p50) | frame-budget |
| ----------------------------------------------------- | -----: | -----: | ------------: | ------------ |
| N=50 setting off (no-op path)                         |  0.000 |  0.000 |         0.004 | green        |
| N=50 peer absent (detection only)                     |  0.001 |  0.001 |         0.012 | green        |
| N=50 peer healthy (20% misses, inversion path)        |  0.163 |  0.306 |         3.263 | green        |
| N=50 ui pipeline (filter+map+build, healthy)          |  0.147 |  0.171 |         2.931 | green        |
| N=50 peer broken (getters throw)                      |  0.025 |  0.026 |         0.499 | green        |
| N=200 setting off (no-op path)                        |  0.000 |  0.000 |         0.000 | green        |
| N=200 peer absent (detection only)                    |  0.000 |  0.000 |         0.002 | green        |
| N=200 peer healthy (20% misses, inversion path)       |  0.603 |  0.954 |         3.017 | green        |
| N=200 ui pipeline (filter+map+build, healthy)         |  0.588 |  1.206 |         2.939 | green        |
| N=200 peer broken (getters throw)                     |  0.043 |  0.055 |         0.217 | green        |
| N=500 setting off (no-op path)                        |  0.000 |  0.000 |         0.000 | green        |
| N=500 peer absent (detection only)                    |  0.000 |  0.000 |         0.001 | green        |
| N=500 peer healthy (20% misses, inversion path)       |  1.332 |  2.208 |         2.664 | green        |
| N=500 ui pipeline (filter+map+build, healthy)         |  1.337 |  2.062 |         2.674 | green        |
| N=500 peer broken (getters throw)                     |  0.071 |  0.081 |         0.141 | green        |
| N=1000 setting off (no-op path)                       |  0.000 |  0.000 |         0.000 | green        |
| N=1000 peer absent (detection only)                   |  0.000 |  0.000 |         0.000 | green        |
| N=1000 peer healthy (20% misses, inversion path)      |  2.710 |  4.026 |         2.710 | green        |
| N=1000 ui pipeline (filter+map+build, healthy)        |  2.775 |  4.539 |         2.775 | green        |
| N=1000 peer broken (getters throw)                    |  0.147 |  0.176 |         0.147 | green        |
| N=2000 setting off (no-op path)                       |  0.000 |  0.000 |         0.000 | green        |
| N=2000 peer absent (detection only)                   |  0.000 |  0.000 |         0.000 | green        |
| N=2000 peer healthy (20% misses, inversion path)      |  5.519 |  7.285 |         2.759 | yellow       |
| N=2000 ui pipeline (filter+map+build, healthy)        |  5.412 |  8.488 |         2.706 | yellow       |
| N=2000 peer broken (getters throw)                    |  0.209 |  0.234 |         0.104 | green        |
| N=50 peer healthy, misses answered at target map      |  0.021 |  0.024 |         0.423 | green        |
| N=50 peer healthy, misses answered at exact api (0)   |  0.018 |  0.018 |         0.356 | green        |
| N=2000 peer healthy, misses answered at target map    |  0.611 |  0.700 |         0.305 | green        |
| N=2000 peer healthy, misses answered at exact api (0) |  0.549 |  0.632 |         0.274 | green        |
| N=50 peer healthy, 10k-entry peer cache map           | 13.100 | 17.287 |       262.001 | red          |
| render-side styleAttr (50 rows, warm pass map)        |  0.005 |  0.010 |         0.095 | green        |
| mock overhead wrapped getColorForLinkText ×1e5        |  3.211 |  3.378 |    32 ns/call | green        |
| mock overhead raw mock fn ×1e5                        |  3.538 |  3.854 |    35 ns/call | green        |

Per-pass peer member calls under the healthy/broken mocks (instrumentation,
fresh mock per row — proves which optional members the consumer really calls):

| Words | peer                   | getColorForLinkText | getTargetColorMap | getTextColorMap | getVersion | getColorRevision |
| ----: | ---------------------- | ------------------: | ----------------: | --------------: | ---------: | ---------------: |
|    50 | healthy (20% misses)   |                  54 |                 1 |               1 |      **0** |            **0** |
|  2000 | healthy (20% misses)   |                2105 |                 1 |               1 |      **0** |            **0** |
|    50 | broken (getters throw) |       0 (all throw) |                 0 |               0 |      **0** |            **0** |

## 3. Interpretation

### 3a. Where the healthy-path time goes (CPU profile, `--cpu-prof`)

Self-time across the whole bench run: `findCacheKeySeparator` 43.4%,
`invertColorCacheByLinkText` 17.4%, mock `getColorForLinkText` 8.3%, GC 7.0%.
That is ~60% of all sampled time inside the cache-key inversion walk — the
stage-3 fallback that inverts the peer's **entire** `getTextColorMap()` into
text → color, once per pass, the first time ANY word misses both the exact and
target stages. The walk does 4 × `indexOf("-<mode>-")` per entry (all four LC
mode tokens) plus regexes and map writes.

Derived inversion cost, healthy-inversion minus target-map rows
(per peer-map entry, per pass): **2.84 µs @ 50 entries, 2.45 µs @ 2000,
1.30 µs @ 10,050** (marginal cost per entry drops as maps grow, but the sum
grows linearly). This is why the N-sweep rows read as constant ~2.7–3.3
µs/word — the map is pass-sized there — and why the 10k-map row explodes:
**inversion cost tracks the peer map size, not the suggestion count.**

### 3b. No-op and degraded paths behave as contracted

- Setting off: p50 0.000 ms with a _healthy-peer app_ passed in as a canary —
  if the implementation ever touched `app` while disabled, this number would
  jump to detection cost. It does not touch it (matches the docstring claim).
- Peer absent: one detection read, silent, ≤0.001 ms at every N.
- Broken peer: exceptions do **not** repeat per word. `createPeerColorResolver`
  latches a member as broken after its first throw (`exactBroken` /
  `targetBroken` / `inversionBroken`), so the worst case is ≤3 throws per pass
  plus an O(words) fallthrough at ~0.10–0.50 µs/word — cheaper than a healthy
  pass. The task's hypothesized "exception-per-word defensive probing" worst
  case does not exist in the current code, so there is nothing to measure
  beyond this.
- A mismatching or throwing `getVersion`/`getColorRevision` is **free**: the
  consumer never calls them (instrumentation table shows 0 calls on healthy and
  broken peers). They are bound during detection only. Version-gate concerns
  for the color API therefore cost nothing per pass today.

### 3c. Wiring overhead is noise

`ui pipeline (filter+map+build)` vs helper-only rows differ by ≤0.2 ms at
N=2000 and are within noise elsewhere (the pipeline row is sometimes _faster_,
i.e. run-to-run layout noise dominates the filter+map allocation). Render-side
`suggestionRowColorStyleAttr` (map.get + safe-color regex) is ~0.1 µs/row for
50 rows — invisible against the popup frame.

### 3d. Honesty caveats (what this measurement does NOT claim)

- Mock peer getters are O(1); real LC re-inverts its cache inside
  `getTargetColorMap()` and predicts inside `getColorForLinkText` — real passes
  will be _slower_ than these numbers, never faster.
- The 20% miss share is a chosen stress value (the plan only says "include some
  misses"); real miss rates are unknown. The two miss-shape variants bound the
  answer: cost is 0.27–0.42 µs/word without inversion, ~3 µs/word with it.
- The 10k-map row models a novel vault where LC has colored ~10k links. If
  real LC caches lazily (only links actually rendered), the real map can be
  smaller — but nothing in the consumer code bounds the cost, so the vault-size
  hazard stands.
- Node 25 on an M-series Mac; an Obsidian renderer process (Chromium) will
  differ, but the O(peer-map-size) structure is implementation, not platform.
- No caching was added or measured (per task constraint); scenarios rebuild
  everything per pass, mirroring the production "no cache across passes" rule.

## 4. Verdict vs the plan's gates

- `colorizeInternalLinkSuggestions` default-on gate ("< 0.1 ms with peer
  present", 50-link sample): **not met in all regimes** — passes at
  0.018–0.021 ms when the peer answers everything (exact/target), fails at
  0.163 ms once inversion runs, fails at 13.1 ms with a vault-sized peer map.
  Recommend C1 (skip inversion when `getTargetColorMap` exists) before any
  default-on decision, then re-run this bench.
- The per-pass no-op contract (setting off) and graceful degradation (peer
  absent / broken) are verified within budget.
- The remaining plan gate items (50-link color correctness sample, load-order
  behavior) are behavioral and out of scope here.

## 5. How to reproduce

```sh
node bench/colorize-run.mjs                     # 30 measured + 20 warmup per scenario
BENCH_N=21 BENCH_WARMUP=20 node bench/colorize-run.mjs   # house-style N
```

Output: printed markdown + `bench/results/latest-colorize.md` and
`.json` (gitignored). CPU profile used in §3a:
`node --cpu-prof --cpu-prof-dir=tmp/colorize-prof --expose-gc bench/.gen/colorize.cjs`.

Files: `bench/scenarios/colorize.ts` (mocks + scenario matrix),
`bench/colorize-main.ts` (runner main), `bench/colorize-run.mjs` (esbuild +
node wrapper), `package.json` (`benchmark:colorize` script). Production
`src/` untouched.

## Verification

- `pnpm typecheck` clean (bench files are outside its `include`, they are
  esbuild-bundled; no src changes).
- `pnpm test` — 707/707 tests passing across 23 suites (unchanged by this
  change; the bench is not part of the jest run, matching how `bench/` is
  excluded today).
- `npx prettier --check bench/scenarios/colorize.ts bench/colorize-main.ts
bench/colorize-run.mjs` clean.
