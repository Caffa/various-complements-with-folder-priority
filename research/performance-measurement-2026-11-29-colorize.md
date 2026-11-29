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

**Update (same day): follow-up C1 is implemented** — the consumer now skips
the stage-3 cache-key inversion walk whenever the peer exposes
`getTargetColorMap` (its keys already equal the cleaned cache-key tails this
inversion recovers) and it did not throw this pass. Per-pass cost drops to
**0.019–0.026 ms at N=50** in every regime and the vault-sized peer-map case
falls **13.1 → 0.019 ms** (§6 before/after). Inversion remains only for
peers lacking the method (older LC builds) and for a thrown target map, at
the pre-C1 costs this summary records.

### Ranked follow-ups (C1 implemented the same day — §6; C2/C3 remain proposals)

| Idea                                                                                                                                                                                                                      | Expected impact                                                   | Effort    | Risk                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------- | --------------------------------------------------------------------- |
| **C1. Skip cache-key inversion when `getTargetColorMap` exists** (its keys are the same cleaned link texts as the cache-key tails — inversion can only add entries for texts LC never colored) — **implemented same day** | measured: 5.5 → 0.657 ms @ N=2000; 13.1 → 0.019 ms @ 10k map (§6) | ~5 lines  | Low (last-resort colors disappear for never-colored texts — cosmetic) |
| **C2. If inversion must stay: bound it** (cap entries walked, or skip when map size ≫ words this pass)                                                                                                                    | 10k-map case → ≤0.1 ms                                            | ~10 lines | Low-medium (incomplete map ⇒ scattered default colors)                |
| **C3. Only invert when a miss actually needs stage 3 more than once per pass** (already the case — cost is the walk itself, not the lookup)                                                                               | — (documents why C1/C2 are the real levers)                       | —         | —                                                                     |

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
30 measured iterations — this is the **pre-C1** run; §6 records the post-C1
final run and the before/after comparison. `frame-budget` uses the house rule
(p95: green < 5 ms, yellow ≤ 16.7 ms, red > 16.7 ms).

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
fresh mock per row — proves which optional members the consumer really calls;
pre-C1: the healthy peer still answered `getTextColorMap` once per pass —
post-C1 it is never called, §6):

| Words | peer                   | getColorForLinkText | getTargetColorMap | getTextColorMap | getVersion | getColorRevision |
| ----: | ---------------------- | ------------------: | ----------------: | --------------: | ---------: | ---------------: |
|    50 | healthy (20% misses)   |                  54 |                 1 |               1 |      **0** |            **0** |
|  2000 | healthy (20% misses)   |                2105 |                 1 |               1 |      **0** |            **0** |
|    50 | broken (getters throw) |       0 (all throw) |                 0 |               0 |      **0** |            **0** |

## 3. Interpretation

### 3a. Where the healthy-path time goes (CPU profile, `--cpu-prof`)

Self-time across the whole bench run (**pre-C1 run**; post-C1 the inversion
walk is never entered for peers exposing `getTargetColorMap`, §6):
`findCacheKeySeparator` 43.4%,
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
  present", 50-link sample): **met after C1 (implemented the same day)** —
  0.019–0.026 ms across the healthy regimes at N=50, and the vault-sized
  peer-map hazard is eliminated (10k-entry map: 13.1 → 0.019 ms; §6).
  Pre-C1 this failed at 0.163 ms (inversion) and 13.1 ms (vault-sized map).
- Residual hazard (unchanged, out of the C1 contract): peers **without**
  `getTargetColorMap` (older LC builds) still pay the O(peer-map) inversion
  walk — the pre-C1 numbers apply; no post-C1 scenario mocks that shape.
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
node wrapper), `package.json` (`benchmark:colorize` script). The only `src/`
change is the post-C1 stage-3 skip in
`src/provider/internal-link-suggestion-colors.ts` (§6).

## 6. Follow-up C1 — skip stage-3 inversion when `getTargetColorMap` exists (implemented)

Implemented 2026-11-29, after the pre-C1 run recorded in §2: when the peer
exposes `getTargetColorMap` **and it did not throw this pass**, stage 3
(cache-key inversion, O(peer map size)) never runs. The map's keys already
equal the cleaned link texts the inversion would recover from the cache-key
tails, so the walk could only surface colors for texts LC never colored.
Stage 3 still runs for peers without the method (older LC builds, graceful
degradation unchanged) and when the target map **threw** (broken-peer
behavior preserved; the pass latches the member, so no later call covers
it within that pass). Behavior is pinned in
`src/provider/internal-link-suggestion-colors.test.ts` ("cache-key inversion
gating (stage 3, follow-up C1)"), and the bench gained a build-time guard
that throws if `getTextColorMap` is ever called while `getTargetColorMap`
is present and working.

Post-C1 final run: 2026-11-29T07:16:46.184Z, Node v25.6.1 (darwin/arm64),
same host as the pre-C1 run, 20 warmup + 30 measured iterations.

| Scenario                                                        | p50 ms | p95 ms | µs/word (p50) | frame-budget |
| --------------------------------------------------------------- | -----: | -----: | ------------: | ------------ |
| N=50 setting off (no-op path)                                   |  0.000 |  0.000 |         0.004 | green        |
| N=50 peer absent (detection only)                               |  0.001 |  0.001 |         0.012 | green        |
| N=50 peer healthy (20% misses, inversion path)                  |  0.025 |  0.036 |         0.509 | green        |
| N=50 ui pipeline (filter+map+build, healthy)                    |  0.026 |  0.031 |         0.511 | green        |
| N=50 peer broken (getters throw)                                |  0.027 |  0.028 |         0.548 | green        |
| N=200 setting off (no-op path)                                  |  0.000 |  0.000 |         0.000 | green        |
| N=200 peer absent (detection only)                              |  0.000 |  0.000 |         0.002 | green        |
| N=200 peer healthy (20% misses, inversion path)                 |  0.092 |  0.111 |         0.458 | green        |
| N=200 ui pipeline (filter+map+build, healthy)                   |  0.092 |  0.106 |         0.458 | green        |
| N=200 peer broken (getters throw)                               |  0.040 |  0.051 |         0.200 | green        |
| N=500 setting off (no-op path)                                  |  0.000 |  0.000 |         0.000 | green        |
| N=500 peer absent (detection only)                              |  0.000 |  0.000 |         0.001 | green        |
| N=500 peer healthy (20% misses, inversion path)                 |  0.238 |  0.287 |         0.475 | green        |
| N=500 ui pipeline (filter+map+build, healthy)                   |  0.246 |  0.285 |         0.493 | green        |
| N=500 peer broken (getters throw)                               |  0.072 |  0.091 |         0.144 | green        |
| N=1000 setting off (no-op path)                                 |  0.000 |  0.000 |         0.000 | green        |
| N=1000 peer absent (detection only)                             |  0.000 |  0.000 |         0.000 | green        |
| N=1000 peer healthy (20% misses, inversion path)                |  0.385 |  0.509 |         0.385 | green        |
| N=1000 ui pipeline (filter+map+build, healthy)                  |  0.390 |  0.543 |         0.390 | green        |
| N=1000 peer broken (getters throw)                              |  0.123 |  0.173 |         0.123 | green        |
| N=2000 setting off (no-op path)                                 |  0.000 |  0.000 |         0.000 | green        |
| N=2000 peer absent (detection only)                             |  0.000 |  0.000 |         0.000 | green        |
| N=2000 peer healthy (20% misses, inversion path)                |  0.657 |  0.782 |         0.328 | green        |
| N=2000 ui pipeline (filter+map+build, healthy)                  |  0.751 |  0.858 |         0.376 | green        |
| N=2000 peer broken (getters throw)                              |  0.189 |  0.275 |         0.094 | green        |
| N=50 peer healthy, misses answered at target map                |  0.021 |  0.022 |         0.414 | green        |
| N=50 peer healthy, misses answered at exact api (0)             |  0.020 |  0.024 |         0.392 | green        |
| N=2000 peer healthy, misses answered at target map              |  0.655 |  0.783 |         0.328 | green        |
| N=2000 peer healthy, misses answered at exact api (0)           |  0.589 |  0.738 |         0.295 | green        |
| N=50 peer healthy + target map present, 20% misses (C1 guard)   |  0.019 |  0.019 |         0.374 | green        |
| N=500 peer healthy + target map present, 20% misses (C1 guard)  |  0.181 |  0.240 |         0.363 | green        |
| N=2000 peer healthy + target map present, 20% misses (C1 guard) |  0.664 |  0.834 |         0.332 | green        |
| N=50 peer healthy, 10k-entry peer cache map                     |  0.019 |  0.019 |         0.377 | green        |
| render-side styleAttr (50 rows, warm pass map)                  |  0.006 |  0.006 |         0.116 | green        |
| mock overhead wrapped getColorForLinkText ×1e5                  |  3.393 |  3.477 |    34 ns/call | green        |
| mock overhead raw mock fn ×1e5                                  |  3.694 |  4.027 |    37 ns/call | green        |

The new guard row `peer healthy + target map present, 20% misses (no
inversion)` reuses the stage-2 control mock (`missStage: "target"`) and
asserts, once at bench build time, that `peer.calls.textMap === 0` after a
full pass and that at least one word resolved: stage 2 answers the misses
with O(1) lookups, the O(peer-map) walk never runs. Its numbers match the
"misses answered at target map" control rows, as expected.

### Before/after — affected scenarios only

(pre-C1 final run 2026-11-29T07:12:14.779Z vs post-C1 final run
2026-11-29T07:16:46.184Z, same host and iteration counts; p50 ms.)

| Scenario                                              | pre-C1 | post-C1 | change |
| ----------------------------------------------------- | -----: | ------: | ------ |
| N=50 peer healthy (20% misses, inversion-path mock)   |  0.163 |   0.025 | 6.5×   |
| N=200 peer healthy (20% misses, inversion-path mock)  |  0.603 |   0.092 | 6.6×   |
| N=500 peer healthy (20% misses, inversion-path mock)  |  1.332 |   0.238 | 5.6×   |
| N=1000 peer healthy (20% misses, inversion-path mock) |  2.710 |   0.385 | 7.0×   |
| N=2000 peer healthy (20% misses, inversion-path mock) |  5.519 |   0.657 | 8.4×   |
| N=2000 ui pipeline (filter+map+build, healthy)        |  5.412 |   0.751 | 7.2×   |
| N=50 peer healthy, 10k-entry peer cache map           | 13.100 |   0.019 | 689×   |
| N=2000 misses answered at target map (control)        |  0.611 |   0.655 | ~1×    |
| N=2000 misses answered at exact api (control)         |  0.549 |   0.589 | ~1×    |
| healthy pass `getTextColorMap` calls (N=50 / N=2000)  |  1 / 1 |   0 / 0 | —      |

Unaffected controls (setting off, peer absent, peer broken, render-side
`styleAttr`, mock overhead) moved within run-to-run noise (~1×).

Reading the post-C1 healthy rows honestly:

- In the "inversion path" mock the 20% designed misses now fall through
  stage 2 unanswered and render the theme default — C1's accepted cosmetic
  tradeoff (inversion could only color texts LC never colored, and LC's
  real `getTargetColorMap` is keyed by the same cache-key tails, so the
  mock's divergent maps model a shape real LC does not produce). Those rows
  measure stage-1 probes plus one stage-2 map read (~0.33–0.51 µs/word),
  the shape the pre-C1 exact/target regimes showed.
- The plan's ≤0.1 ms gate at the 50-link sample now passes in every healthy
  regime (0.019–0.026 ms), removing the "conditional" verdict for peers
  that expose `getTargetColorMap` (LC 2.0.8+).
- All bench mocks expose `getTargetColorMap`, so no post-C1 scenario
  exercises the residual inversion path (method-less peers); its cost
  stands as the pre-C1 numbers in §2.
- Mock getters are O(1) (LC-side per-call cost out of scope, §1); the skip
  is structural — the O(peer-map) walk cannot run when the method works,
  whatever LC's real getter cost turns out to be.

## 7. Source mode `cachedOnly` — pin-only coloring as the A/B toggle (implemented)

Implemented 2026-11-29, after §6. The user asked for a second color source:
color **only** links Link Colorer has already pinned (its color cache — the
current page plus pages opened this session) and leave every other suggestion
at the default styling. New setting
`colorizeInternalLinkSuggestionsSource` (`any` | `cachedOnly`, default `any`,
visible only while "Colorize internal link suggestions" is on) drives the
mode. **This mode is the user-facing A/B toggle for popup render cost**: with
`cachedOnly`, stage 1 (`getColorForLinkText`) and stage 3 (cache-key
inversion) are never entered — a word resolves iff one of its editor keys
(`colorProbeTexts` order) is a key in `getTargetColorMap()`. The pinned map is
probed in place O(words) with the same defensive reader stage 2 uses; it is
never copied or walked, so peer-cache size cannot matter (the §3a/§6 O(peer
map) hazard is structurally unreachable in this mode). Unknown stored values
fall back to `any` at the read/use sites (`ColorizeSource.fromName` in the
settings UI, and a `=== "cachedOnly"` check in the helper).

Bench run (same harness as §6): 2026-11-29T07:35:44.722Z, Node v25.6.1
(darwin/arm64), 20 warmup + 30 measured iterations. The stage-2 control mock
(`missStage: "target"`) keeps every word in the pinned map, so the rows
compare 1:1 with the "misses answered at target map" controls, minus the
exact-API cost. Bench-build-time call-counter guards (like the C1 guard)
assert `exact = 0`, `textMap = 0`, `target = 1` per pass, and that the pass
resolved at least one word.

| Scenario                                         | p50 ms | p95 ms | µs/word (p50) | frame-budget |
| ------------------------------------------------ | -----: | -----: | ------------: | ------------ |
| N=50 source=cachedOnly (pinned target map)       |  0.018 |  0.021 |         0.362 | green        |
| N=200 source=cachedOnly (pinned target map)      |  0.076 |  0.089 |         0.380 | green        |
| N=500 source=cachedOnly (pinned target map)      |  0.212 |  0.233 |         0.425 | green        |
| N=1000 source=cachedOnly (pinned target map)     |  0.398 |  0.435 |         0.398 | green        |
| N=2000 source=cachedOnly (pinned target map)     |  0.791 |  0.988 |         0.396 | green        |
| N=50 source=cachedOnly, 10k-entry peer cache map |  0.018 |  0.022 |         0.352 | green        |

Reading these against the §6 controls, honestly:

- At the plan's 50-link gate sample, `cachedOnly` is the **cheapest colored
  mode measured**: 0.018 ms vs 0.019–0.021 ms for the stage-2/`any` rows —
  and flat 0.018 ms even with a 10k-entry pinned cache (vs 0.019 ms for the
  `any` + 10k row; the map-size independence the mode promises).
- At N=2000 `cachedOnly` reads ~1.15–1.25× the stage-2 control (0.791 vs
  0.621–0.632 ms). Structural reason, not noise: every word pays the in-place
  `readColorAt` probe (~2 defensive lookups per probe text), while in the
  control the 80% exact-hits short-circuit at stage 1 without touching the
  map. Both are O(words) at ~0.3–0.4 µs/word — well inside the mock-overhead
  noise band (wrapped exact API ≈ 31–34 ns/call across runs).
- So the honest summary for the A/B decision: `cachedOnly` buys _coverage
  reduction_ (pinned texts only), with measured cost at or below the `any`
  regime at popup-realistic sizes (≤200 words/pass) and within ~25% of it at
  extreme sizes. If real LC's `getColorForLinkText` is slower than the O(1)
  mock (it predicts per call, §1 caveats), `cachedOnly`'s advantage on the
  real plugin grows, since the exact API is never called.
- `any`-mode rows re-measured this run sit within noise of §6 (e.g. N=2000
  healthy 0.682 vs 0.657 ms; N=50 + 10k map 0.019 vs 0.019 ms) — the source
  option is inert for the default mode, byte-identical behavior pinned by
  tests (`unknown stored source values exactly like the default 'any'`).

## Verification

- `pnpm typecheck` clean (bench files are outside its `include`, they are
  esbuild-bundled).
- `pnpm test` — 711/711 tests passing across 23 suites: the 707 pre-existing
  tests plus 4 new stage-3 gating pins in
  `src/provider/internal-link-suggestion-colors.test.ts` (resolve via
  target-map keys without consulting the cache-key map; skip inversion when
  the target map answers nothing; still run when the peer lacks
  `getTargetColorMap`; still run when it throws), with the phantom-word
  fallback test re-pinned to the C1 behavior (no last-resort color when a
  target map exists). The bench is not part of the jest run (excluded).
- `npx prettier --check` clean on
  `src/provider/internal-link-suggestion-colors.ts`, its test,
  `bench/scenarios/colorize.ts`, `bench/colorize-main.ts`, and this doc.
- Bench re-run post-C1: `node bench/colorize-run.mjs` (§6 numbers;
  `bench/results/latest-colorize.*` refreshed, gitignored).
- `cachedOnly` follow-up (§7), same day: `pnpm typecheck` clean; `pnpm test`
  722/722 across 24 suites — the 711 pre-existing plus 8 new pins in
  `src/provider/internal-link-suggestion-colors.test.ts` (cachedOnly answers
  only through the target map with 0 exact/0 cache-map calls even when the
  exact API would answer; word shapes resolve via editor keys incl. markdown
  format; unpinned → no map entry → style attr undefined; empty/missing/
  latched-throw target maps degrade to an empty map with at most one note;
  unknown stored source values byte-identical to `any`), 2 pins in
  `src/option/ColorizeSource.test.ts` (dropdown values, `fromName` fallback),
  and 1 default pin in `src/setting/settings.test.ts`. `npx prettier --check`
  clean on all touched files. Bench re-run: `node bench/colorize-run.mjs`
  (§7 numbers; `bench/results/latest-colorize.*` refreshed, gitignored). The
  helper moved its lookup primitives to
  `src/provider/internal-link-suggestion-colors-probe.ts` to stay under the
  500-line cap; public exports are re-exported, so nothing else imports
  changed.
