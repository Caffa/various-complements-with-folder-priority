/**
 * Scenarios measuring what `colorizeInternalLinkSuggestions` adds to one
 * suggestion pass (see research/performance-measurement-2026-11-29-colorize.md).
 *
 * Every scenario exercises the real per-pass entry point
 * `buildInternalLinkSuggestionColors`, including its `detectOptionalApis` read
 * (the wiring re-detects the peer every pass), against mock Link Colorer APIs.
 * All numbers are per pass over N unique internal-link words.
 */
import type { LinkCoreVersion } from "../../shared-core/types";
import {
  detectOptionalApis,
  LINK_COLORER_PLUGIN_ID,
  type LinkColorApiLike,
} from "../../shared-core/types";
import {
  buildInternalLinkSuggestionColors,
  suggestionRowColorStyleAttr,
  type InternalLinkSuggestionColorInput,
} from "../../src/provider/internal-link-suggestion-colors";

export type ColorizeScenario = {
  name: string;
  /** Words (or rows) the timed region covers; undefined rows are overhead probes. */
  words?: number;
  /** Duration of one run of the timed region, ms. */
  run: () => number;
};

export const SIZES = [50, 200, 500, 1000, 2000] as const;

/** Fraction of cleaned link texts the mock peer refuses to answer (misses). */
const MISS_SHARE = 0.2;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function colorFor(seed: number): string {
  return `#${((Math.imul(seed, 2654435761) >>> 0) % 0xffffff)
    .toString(16)
    .padStart(6, "0")}`;
}

/** LC-style cleaning (`trim().toLowerCase()`; the optional prefix-strip is off). */
function cleanText(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * Deterministic internal-link word set. The mix mirrors a novel vault: basename
 * words (probe chain starts with the path-derived editor key, which misses,
 * then the display text), alias words (LC predicts a color for the alias text),
 * folder-qualified display texts (editor key hits first), and phantoms
 * (display-text keyed).
 */
export function makeWords(n: number): InternalLinkSuggestionColorInput[] {
  const rand = mulberry32(20261129);
  const words: InternalLinkSuggestionColorInput[] = [];
  for (let i = 0; i < n; i++) {
    const roll = rand();
    if (roll < 0.6) {
      const name = `Chapter - T${i}`;
      words.push({
        value: name,
        createdPath: `Sources/${name}.md`,
        phantom: false,
      });
    } else if (roll < 0.75) {
      words.push({
        value: `Alias Label ${i}`,
        createdPath: `Sources/Chapter - T${i}.md`,
        phantom: false,
      });
    } else if (roll < 0.85) {
      const qualified = `Sources/Chapter - T${i}`;
      words.push({
        value: qualified,
        createdPath: `${qualified}.md`,
        phantom: false,
      });
    } else {
      words.push({
        value: `Unresolved notion ${i}`,
        createdPath: "Current/Active Note.md",
        phantom: true,
      });
    }
  }
  return words;
}

/** Which optional members the consumer actually called (instrumentation only). */
export type PeerCallCounts = {
  version: number;
  revision: number;
  exact: number;
  target: number;
  textMap: number;
};

type MockPeer = LinkColorApiLike & {
  getColorRevision?: () => number;
  getVersion?: () => LinkCoreVersion;
  readonly calls: PeerCallCounts;
};

const LC_CACHE_KEY_HEAD = "vibrant-dark-r0-5381-70-90-60-75";

/**
 * Healthy LC mock. Deterministic colors per cleaned text; MISS_SHARE of the
 * pass's words miss the exact API. Where those misses are answered decides
 * which fallback stages run:
 * - missStage "full": absent from exact AND target maps. Pre-C1 these words
 *   fell to cache-key inversion, walking the peer's whole `getTextColorMap()`
 *   once per pass (worst case). The consumer now skips stage 3 whenever
 *   `getTargetColorMap` exists and did not throw, so these words render the
 *   default color and the map is never walked; the walk remains only for
 *   peers without that method.
 * - missStage "target": answered by `getTargetColorMap()` (stage 2), no inversion.
 * - missStage "none": every word exact-hits (best case).
 * `cacheMapMultiplier` pads the peer's cache map with unrelated entries to
 * model a large vault.
 */
export function makeHealthyPeer(
  words: readonly InternalLinkSuggestionColorInput[],
  cacheMapMultiplier = 1,
  seed = 7,
  missStage: "full" | "target" | "none" = "full",
): MockPeer {
  const rand = mulberry32(seed);
  const miss = new Set<string>();
  if (missStage !== "none") {
    for (const word of words) {
      if (rand() < MISS_SHARE) {
        miss.add(cleanText(word.value));
      }
    }
  }

  // LC colors every link it has rendered: the cache-key map holds all words.
  const cacheKeyMap = new Map<string, string>();
  for (const word of words) {
    const cleaned = cleanText(word.value);
    cacheKeyMap.set(
      `${LC_CACHE_KEY_HEAD}-strict-full-${cleaned}`,
      colorFor(cleaned.length * 31 + (cleaned.charCodeAt(0) || 0)),
    );
  }
  for (let i = 0; i < cacheMapMultiplier * words.length; i++) {
    const filler = `filler|text|${i}`;
    cacheKeyMap.set(
      `${LC_CACHE_KEY_HEAD}-strict-full-${filler}`,
      colorFor(i + 104729),
    );
  }

  // Exact answers: "full"/"target" return undefined for the miss set here;
  // "none" has no miss set so nothing misses. "target"-mode misses come back
  // one stage later, from the target map below.
  const targetMap = new Map<string, string>();
  const keyTail = "-strict-full-";
  for (const [key, color] of cacheKeyMap) {
    const cleaned = key.slice(key.indexOf(keyTail) + keyTail.length);
    if (!miss.has(cleaned) || missStage === "target") {
      targetMap.set(cleaned, color);
    }
  }

  const calls: PeerCallCounts = {
    version: 0,
    revision: 0,
    exact: 0,
    target: 0,
    textMap: 0,
  };
  return {
    calls,
    getTextColorMap: () => {
      calls.textMap++;
      return cacheKeyMap;
    },
    getColorForLinkText: (text: string) => {
      calls.exact++;
      const cleaned = cleanText(text);
      if (cleaned.length === 0 || miss.has(cleaned)) {
        return undefined;
      }
      return (
        targetMap.get(cleaned) ??
        colorFor(cleaned.length * 31 + (cleaned.charCodeAt(0) || 0))
      );
    },
    getTargetColorMap: () => {
      calls.target++;
      return targetMap;
    },
    getColorRevision: () => {
      calls.revision++;
      return 7;
    },
    getVersion: () => {
      calls.version++;
      return { api: 1, plugin: "2.0.8" };
    },
  };
}

/** LC-shaped peer whose color getters (and getVersion) all throw: unloaded mid-pass. */
export function makeBrokenPeer(): MockPeer {
  const boom = (): never => {
    throw new Error("peer unloaded");
  };
  const calls: PeerCallCounts = {
    version: 0,
    revision: 0,
    exact: 0,
    target: 0,
    textMap: 0,
  };
  return {
    calls,
    getTextColorMap: boom as unknown as () => ReadonlyMap<string, string>,
    getColorForLinkText: boom,
    getTargetColorMap: boom,
    getColorRevision: boom,
    getVersion: boom,
  };
}

/** Obsidian-shaped app: peer installed and loaded under its plugin id. */
function appWithPeer(peer: MockPeer): unknown {
  return { plugins: { plugins: { [LINK_COLORER_PLUGIN_ID]: peer } } };
}

/** Obsidian-shaped app with other plugins but no Link Colorer. */
const APP_PEER_ABSENT: unknown = {
  plugins: { plugins: { "some-other-plugin": {} } },
};

function timed(fn: () => void): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

export function colorizeScenarios(): ColorizeScenario[] {
  const out: ColorizeScenario[] = [];
  const on = { enabled: true } as const;
  const off = { enabled: false } as const;
  const cachedOnly = { enabled: true, source: "cachedOnly" } as const;

  for (const n of SIZES) {
    const words = makeWords(n);
    const healthyPeerApp = appWithPeer(makeHealthyPeer(words));

    // Setting off: prepareInternalLinkSuggestionColors returns at its guard;
    // the helper is called with enabled:false and must not touch `app`
    // (healthy-peer app passed on purpose as a canary).
    out.push({
      name: `colorize N=${n} setting off (no-op path)`,
      words: n,
      run: () =>
        timed(() =>
          buildInternalLinkSuggestionColors(healthyPeerApp, words, off),
        ),
    });

    out.push({
      name: `colorize N=${n} peer absent (detection only)`,
      words: n,
      run: () =>
        timed(() =>
          buildInternalLinkSuggestionColors(APP_PEER_ABSENT, words, on),
        ),
    });

    out.push({
      name: `colorize N=${n} peer healthy (20% misses, inversion path)`,
      words: n,
      run: () =>
        timed(() =>
          buildInternalLinkSuggestionColors(healthyPeerApp, words, on),
        ),
    });

    // Mirrors prepareInternalLinkSuggestionColors' UI-side extraction.
    const wiredWords = words.map((w) => ({
      ...w,
      type: "internalLink" as const,
    }));
    out.push({
      name: `colorize N=${n} ui pipeline (filter+map+build, healthy)`,
      words: n,
      run: () =>
        timed(() => {
          const targets = wiredWords.filter(
            (word) => word.type === "internalLink",
          );
          buildInternalLinkSuggestionColors(
            healthyPeerApp,
            targets.map((word) => ({
              value: word.value,
              createdPath: word.createdPath,
              phantom: word.phantom ?? false,
            })),
            on,
          );
        }),
    });

    out.push({
      name: `colorize N=${n} peer broken (getters throw)`,
      words: n,
      run: () =>
        timed(() =>
          buildInternalLinkSuggestionColors(
            appWithPeer(makeBrokenPeer()),
            words,
            on,
          ),
        ),
    });
  }

  // Miss-shape variants at the sweep's ends: where a designed exact-miss is
  // answered decides how much of the fallback chain runs per pass.
  for (const n of [50, 2000] as const) {
    const words = makeWords(n);
    for (const missStage of ["target", "none"] as const) {
      const app = appWithPeer(makeHealthyPeer(words, 1, 7, missStage));
      out.push({
        name: `colorize N=${n} peer healthy, misses answered at ${
          missStage === "target"
            ? "target map (stage 2)"
            : "exact api (0 misses)"
        }`,
        words: n,
        run: () =>
          timed(() => buildInternalLinkSuggestionColors(app, words, on)),
      });
    }
  }

  // Follow-up C1 guard + cost row: a healthy peer whose getTargetColorMap
  // answers the 20% exact-misses. Its keys are the same cleaned link texts as
  // the cache-key tails, so stage 2 must resolve every miss with O(1)
  // lookups and the O(peer-map) cache-key inversion walk must never run. The
  // mock's getTextColorMap counter is the spy — inversion calls it exactly
  // once (lazily memoized), so textMap === 0 after a pass proves inversion
  // did not run. Asserted once here, untimed; a regression that re-enables
  // inversion for target-map peers fails the bench loudly at build time.
  for (const n of [50, 500, 2000] as const) {
    const words = makeWords(n);
    const peer = makeHealthyPeer(words, 1, 7, "target");
    const app = appWithPeer(peer);
    const { map } = buildInternalLinkSuggestionColors(app, words, on);
    if (peer.calls.textMap !== 0) {
      throw new Error(
        `cache-key inversion ran although getTargetColorMap is present ` +
          `(getTextColorMap calls: ${peer.calls.textMap}); stage-3 skip regressed`,
      );
    }
    if (map.size === 0) {
      throw new Error(
        "target-map scenario resolved no colors; stage-2 resolution broken",
      );
    }
    out.push({
      name: `colorize N=${n} peer healthy + target map present, 20% misses (no inversion)`,
      words: n,
      run: () => timed(() => buildInternalLinkSuggestionColors(app, words, on)),
    });
  }

  // Source-mode `cachedOnly` — the user-facing A/B toggle for popup render
  // cost: a word is colored iff one of its editor keys is in the peer's pinned
  // target map; the exact API and the cache-key map are never touched (call
  // counters assert that once per size, like the C1 guard above).
  for (const n of SIZES) {
    const words = makeWords(n);
    // Stage-2 control mock: every word stays in the target map, so the rows
    // compare 1:1 with "misses answered at target map", minus the exact API.
    const peer = makeHealthyPeer(words, 1, 7, "target");
    const app = appWithPeer(peer);
    const { map } = buildInternalLinkSuggestionColors(app, words, cachedOnly);
    const { exact, textMap, target } = peer.calls;
    if (exact !== 0 || textMap !== 0 || target !== 1 || map.size === 0) {
      throw new Error(
        `cachedOnly consulted beyond the pinned target map (exact: ${exact}, textMap: ${textMap}, target: ${target}, resolved: ${map.size})`,
      );
    }
    out.push({
      name: `colorize N=${n} source=cachedOnly (pinned target map, exact api unused)`,
      words: n,
      run: () =>
        timed(() => buildInternalLinkSuggestionColors(app, words, cachedOnly)),
    });
  }

  // cachedOnly against a vault-sized peer cache: the pinned map is probed in
  // place O(words), never copied or walked, so cost stays pass-size.
  {
    const words = makeWords(50);
    const app = appWithPeer(makeHealthyPeer(words, 200, 11));
    out.push({
      name: "colorize N=50 source=cachedOnly, 10k-entry peer cache map",
      words: 50,
      run: () =>
        timed(() => buildInternalLinkSuggestionColors(app, words, cachedOnly)),
    });
  }

  // Oversized realistic vault: the pass is 50 words but the peer's cache-key
  // map holds 10k entries. Before C1 a single miss-word triggered the full
  // O(map) inversion walk here; with the skip (this peer exposes
  // getTargetColorMap and it did not throw) the map is never read, so the
  // row must stay near the stage-2 rows regardless of cacheMapMultiplier.
  {
    const words = makeWords(50);
    const oversizedApp = appWithPeer(makeHealthyPeer(words, 200, 11));
    out.push({
      name: "colorize N=50 peer healthy, 10k-entry peer cache map (20% misses)",
      words: 50,
      run: () =>
        timed(() => buildInternalLinkSuggestionColors(oversizedApp, words, on)),
    });
  }

  // Render-side cost: what renderSuggestion adds per internal-link row when
  // the pass map is already built (map.get + safe-color check).
  {
    const words = makeWords(50);
    const { map } = buildInternalLinkSuggestionColors(
      appWithPeer(makeHealthyPeer(words)),
      words,
      on,
    );
    out.push({
      name: "colorize render-side styleAttr (50 rows, warm pass map)",
      words: 50,
      run: () =>
        timed(() => {
          for (const word of words) {
            suggestionRowColorStyleAttr(map.get(word.value));
          }
        }),
    });
  }

  // Mock per-call overhead, through the exact wrapper detectOptionalApis binds
  // (closure + string type check per call) and raw for comparison. Dividing the
  // run time by 1e5 gives ns/call.
  return out.concat(mockOverheadScenarios());
}

/**
 * Mock-overhead rows: time 1e5 calls of the wrapped (consumer-facing) and raw
 * mock `getColorForLinkText`. Detection runs once outside the timed region so
 * only call overhead is timed.
 */
export function mockOverheadScenarios(): ColorizeScenario[] {
  const words = makeWords(200);
  const peer = makeHealthyPeer(words);
  const api = detectOptionalApis(appWithPeer(peer)).linkColorer;
  if (
    api?.getColorForLinkText === undefined ||
    peer.getColorForLinkText === undefined
  ) {
    throw new Error("mock peer was not accepted by detectOptionalApis");
  }
  const probeText = words[0].value;
  const CALLS = 100_000;

  const benchCalls = (fn: (text: string) => unknown): number =>
    timed(() => {
      for (let i = 0; i < CALLS; i++) {
        fn(probeText);
      }
    });

  return [
    {
      name: `mock overhead wrapped getColorForLinkText x${CALLS} (ns/call = ms/1e5)`,
      run: () => benchCalls((text) => api.getColorForLinkText!(text)),
    },
    {
      name: `mock overhead raw mock fn x${CALLS} (ns/call = ms/1e5)`,
      run: () => benchCalls((text) => peer.getColorForLinkText!(text)),
    },
  ];
}
