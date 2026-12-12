import {
  detectOptionalApis,
  type LinkColorApiLike,
} from "../../shared-core/types";
import type { InternalLinkSuggestionColorInput } from "./internal-link-suggestion-colors-probe";
import {
  colorProbeTexts,
  describeError,
  EMPTY_MAP,
  isSafeCssColor,
  readColorAt,
  readColorEntries,
} from "./internal-link-suggestion-colors-probe";

// Public API surface preserved for consumers importing from this module (the
// primitives live in internal-link-suggestion-colors-probe.ts now).
export {
  colorProbeTexts,
  editorLinkKeyFromPath,
} from "./internal-link-suggestion-colors-probe";
export type { InternalLinkSuggestionColorInput };

/**
 * Consumes Link Colorer's color API to paint internal-link suggestions the
 * same color the peer paints the matching link in the editor.
 *
 * Contract (see shared-core/INTEGRATION.md §2-§3):
 * - Everything here is per-pass: detect the peer, build one value -> color
 *   map for this pass's words, and hold nothing. A stale color is worse than
 *   no color.
 * - Probe texts are derived per word shape by `colorProbeTexts`: resolved
 *   words are keyed by the path-derived editor key first (Link Colorer colors
 *   the rendered link by its target text, not by the alias a suggestion row
 *   displays), then the display-text chain as fallback; phantom (unresolved)
 *   words stay display-text keyed. All three stages below probe the same
 *   ordered list.
 * - Default source (`any`): resolution fallback chain per suggestion value
 *   `getTargetColorMap()` (pinned exact cache, checked across all probes) →
 *   `getColorForLinkText(text)` (exact lookup / uncached prediction per
 *   probe) → cache-key inversion of `getTextColorMap()` (heuristic, last
 *   resort). The target map is checked first because `getColorForLinkText`
 *   predicts a non-undefined color on cache miss, so probing it first
 *   preempted exact pinned hits on later probes in `getTargetColorMap()`.
 *   Inversion runs only for peers without a usable target map: when
 *   `getTargetColorMap` exists it is keyed by the same cleaned link texts
 *   the inversion would recover from the cache-key tails, so the inversion
 *   walk (O(peer map size) per pass) could only surface colors for texts LC
 *   never colored — it is skipped. It still runs for peers lacking the
 *   method and, preserving broken-peer degradation, when the target map
 *   threw this pass.
 * - `cachedOnly` source: colors come exclusively from `getTargetColorMap()`
 *   — the peer's pinned cache for links it has already colored (the current
 *   page plus pages opened this session). No exact probe, no inversion: a
 *   word resolves iff one of its editor keys is a key there; unpinned words
 *   render the theme default. The user-facing A/B toggle for popup render
 *   cost; unknown stored values fall back to `any`.
 * - All peer access is wrapped; any failure degrades to default rendering
 *   with at most one debug note per pass.
 * - No `vault.getMarkdownFiles()`, no vault scans, no detection result cached
 *   across passes.
 */

/**
 * Link Colorer encodes the cleaned link text as the tail of its internal
 * cache key: `${palette}-${theme}-r${rev}-${seed}-${ranges}-${modeKey}-${text}`
 * (verified 2.0.8, `buildCacheKey` in LC's color-utils.ts). `modeKey` is one
 * of the `HashMode` settings values — `strict-full` (LC's default),
 * `strict-acronym`, `phonetic-ipa`, `random` — so inversion must know all
 * four spellings, not just `-random-`. The key head (palette name, theme,
 * revision, seed, numeric ranges) never contains a mode token and the text
 * always follows it, so the *earliest* token occurrence is the separator
 * even when the text itself repeats one. A future version may change the
 * format — inversion then returns nothing and words simply render with the
 * default color.
 */
const COLOR_CACHE_KEY_MODE_TOKENS = [
  "strict-full",
  "strict-acronym",
  "phonetic-ipa",
  "random",
] as const;

export interface InternalLinkSuggestionColors {
  /** value -> CSS color. Missing/unsafe colors mean "render with the theme default". */
  readonly map: ReadonlyMap<string, string>;
  /**
   * At most one debug line per pass explaining a degraded state, or null when
   * the peer is simply absent (the normal case — stays silent).
   */
  readonly note: string | null;
}

/** Best-effort: recover the link text from a Link Colorer cache key. */
export function linkTextFromColorCacheKey(key: string): string | undefined {
  const separator = findCacheKeySeparator(key);
  if (separator === undefined) {
    return undefined;
  }
  const text = key.slice(separator.index + separator.tokenLength);
  return text.length === 0 ? undefined : text;
}

/**
 * Locates the `-${modeKey}-` separator between the key head and the cleaned
 * link text. The earliest of the four known mode tokens wins, never a later
 * occurrence inside the text itself (see COLOR_CACHE_KEY_MODE_TOKENS).
 */
function findCacheKeySeparator(
  key: string,
): { index: number; tokenLength: number } | undefined {
  let separator: { index: number; tokenLength: number } | undefined;
  for (const token of COLOR_CACHE_KEY_MODE_TOKENS) {
    const index = key.indexOf(`-${token}-`);
    if (index >= 0 && (separator === undefined || index < separator.index)) {
      separator = { index, tokenLength: token.length + 2 };
    }
  }
  return separator;
}

/**
 * Inverts the peer's internal cache-key -> color map into text -> color.
 *
 * Theme is part of the key (a vault viewed in both themes holds two entries
 * per text), so entries whose key head mentions the current theme win over
 * first-seen entries. Only invoked for peers without a `getTargetColorMap`
 * (or when it threw this pass): LC builds exposing that API already answer
 * with the same keys this inversion would produce.
 */
function invertColorCacheByLinkText(
  textColorRaw: unknown,
  isDarkTheme: boolean,
): ReadonlyMap<string, string> {
  const entries = readColorEntries(textColorRaw);
  if (entries === undefined) {
    return EMPTY_MAP;
  }
  const themeTag = isDarkTheme ? "-dark-" : "-light-";

  const byText = new Map<string, string>();
  const themed = new Map<string, string>();
  for (const [key, color] of entries) {
    if (!isSafeCssColor(color)) {
      continue;
    }
    const text = linkTextFromColorCacheKey(key);
    if (text === undefined) {
      continue;
    }
    if (!byText.has(text)) {
      byText.set(text, color);
    }
    const separator = findCacheKeySeparator(key);
    if (
      separator !== undefined &&
      key.slice(0, separator.index).includes(themeTag) &&
      !themed.has(text)
    ) {
      themed.set(text, color);
    }
  }

  if (themed.size === 0) {
    return byText;
  }
  const merged = new Map<string, string>();
  for (const [text, color] of byText) {
    merged.set(text, themed.get(text) ?? color);
  }
  return merged;
}

function defaultIsDarkTheme(): boolean {
  // `typeof` guard: outside Obsidian (e.g. unit tests) there is no document at
  // all, and reading the bare global would throw a ReferenceError.
  if (typeof document === "undefined") {
    return true;
  }
  return document.body?.classList.contains("theme-dark") ?? true;
}

/**
 * One pass's resolver over a detected peer API. Keeps per-pass state only:
 * lazily materialized target lookups and the inverted cache map, plus at most
 * one degradation note. A member that threw once is not called again in this
 * pass (the peer likely unloaded mid-pass).
 */
function createPeerColorResolver(
  api: LinkColorApiLike,
  isDark: boolean,
  useMarkdownLinkFormat: boolean,
) {
  let note: string | null = null;

  const setNote = (value: string) => {
    // At most one debug line per pass: first failure reason wins.
    if (note === null) {
      note = value;
    }
  };

  let exactBroken = false;
  let targetBroken = false;
  let inversionBroken = false;
  let targetRaw: unknown;
  let targetRead = false;
  let inverted: ReadonlyMap<string, string> | undefined;

  const resolve = (
    word: InternalLinkSuggestionColorInput,
  ): string | undefined => {
    // The first probe is the exact text LC colors the rendered link by (the
    // path-derived editor key for resolved words); with a healthy peer it
    // also answers display texts. Every stage below walks this same ordered
    // list, so probe order carries the correctness.
    const probes = colorProbeTexts(word, useMarkdownLinkFormat);

    // 1. Optional target map: LC's pinned exact cache, checked across all
    //    probes first because `getColorForLinkText` predicts a non-undefined
    //    color on cache miss, so probing it first would preempt exact pinned
    //    hits on later probes here. LC's keys are cleaned link text
    //    (verified: never a vault path), so the same probe list applies.
    if (!targetBroken && api.getTargetColorMap !== undefined) {
      try {
        if (!targetRead) {
          targetRaw = api.getTargetColorMap();
          targetRead = true;
        }
        const color = readColorAt(targetRaw, probes);
        if (color !== undefined) {
          return color;
        }
      } catch (e) {
        targetBroken = true;
        setNote(
          `Link Colorer getTargetColorMap failed (${describeError(e)}); falling back.`,
        );
      }
    }

    // 2. Exact primitive: color for the probe texts in order.
    if (!exactBroken) {
      const exact = api.getColorForLinkText;
      if (exact !== undefined) {
        try {
          for (const text of probes) {
            const color = exact(text);
            if (color !== undefined && isSafeCssColor(color)) {
              return color;
            }
          }
        } catch (e) {
          exactBroken = true;
          setNote(
            `Link Colorer getColorForLinkText failed (${describeError(e)}); falling back.`,
          );
        }
      }
    }

    // 3. Cache-key inversion (heuristic, verified for Link Colorer 2.0.8).
    //    Inverted map keys are cleaned (lowercased) link texts, so try the
    //    lowercase probe first and the raw text as a defensive fallback.
    //
    //    Skipped when the peer exposes `getTargetColorMap` and it did not
    //    throw this pass: its keys equal the cleaned link texts this walk
    //    would recover, so the O(peer-map-size) walk could only add colors
    //    for texts LC never colored. Runs for peers without the method and,
    //    preserving the broken-peer contract, when the target map threw —
    //    `targetBroken` is latched for the pass, so no later successful
    //    target-map call can cover stage 3's misses within this pass.
    if (
      !inversionBroken &&
      (api.getTargetColorMap === undefined || targetBroken)
    ) {
      try {
        inverted ??= invertColorCacheByLinkText(api.getTextColorMap(), isDark);
        for (const text of probes) {
          const color = inverted.get(text.toLowerCase()) ?? inverted.get(text);
          if (color !== undefined) {
            return color;
          }
        }
        return undefined;
      } catch (e) {
        inversionBroken = true;
        setNote(
          `Link Colorer color cache inversion failed (${describeError(e)}); falling back.`,
        );
      }
    }

    return undefined;
  };

  return {
    resolve,
    get note(): string | null {
      return note;
    },
  };
}

/**
 * One pass's resolver in `cachedOnly` source mode: colors come exclusively
 * from the peer's `getTargetColorMap()` — Link Colorer's pinned color cache
 * for links it has already colored (the current page plus pages opened this
 * session). The exact probe and the cache-key inversion are never touched, so
 * unpinned suggestions keep the theme default; a word resolves iff one of its
 * editor keys (`colorProbeTexts` order) is a key in that map.
 *
 * Per-pass state and degradation semantics mirror
 * {@link createPeerColorResolver}: one lazy target read (the map is probed
 * O(words) in place, never copied — the pinned cache can be vault-sized),
 * a latched break, at most one note. A missing member or a throw yields an
 * empty pass map: the mode has no other source by design.
 */
function createCachedOnlyColorResolver(
  api: LinkColorApiLike,
  useMarkdownLinkFormat: boolean,
) {
  let note: string | null = null;

  const setNote = (value: string) => {
    // At most one debug line per pass: first failure reason wins.
    if (note === null) {
      note = value;
    }
  };

  let targetBroken = false;
  let targetRaw: unknown;
  let targetRead = false;

  const resolve = (
    word: InternalLinkSuggestionColorInput,
  ): string | undefined => {
    if (targetBroken) {
      return undefined;
    }
    const probes = colorProbeTexts(word, useMarkdownLinkFormat);
    try {
      if (!targetRead) {
        targetRead = true;
        if (api.getTargetColorMap === undefined) {
          targetBroken = true;
          setNote(
            "Link Colorer getTargetColorMap is not available; cachedOnly colors nothing this pass.",
          );
          return undefined;
        }
        targetRaw = api.getTargetColorMap();
      }
      return readColorAt(targetRaw, probes);
    } catch (e) {
      targetBroken = true;
      setNote(
        `Link Colorer getTargetColorMap failed (${describeError(e)}); cachedOnly keeps the default color.`,
      );
      return undefined;
    }
  };

  return {
    resolve,
    get note(): string | null {
      return note;
    },
  };
}

/**
 * Builds the value -> color map for one suggestion pass.
 *
 * With `enabled: false` (the default setting) this returns immediately and
 * never touches `app` — zero peer-detection cost. With the peer absent it
 * also returns immediately after the one detection read, silently.
 */
export function buildInternalLinkSuggestionColors(
  app: unknown,
  words: readonly InternalLinkSuggestionColorInput[],
  options: {
    enabled: boolean;
    /**
     * Where colors come from: `"cachedOnly"` colors only suggestions whose
     * link text the peer has already pinned (its target color map); any
     * other value — including unknown stored ones — means the default
     * `"any"` full resolution chain. This is the user-facing A/B toggle for
     * popup render cost: cachedOnly skips the exact probe and the inversion
     * walk entirely.
     */
    source?: string;
    isDarkTheme?: () => boolean;
    /** True when VC inserts markdown-format links (`useWikiLinks` off). */
    useMarkdownLinkFormat?: boolean;
  },
): InternalLinkSuggestionColors {
  if (!options.enabled || words.length === 0) {
    return { map: EMPTY_MAP, note: null };
  }

  try {
    const { linkColorer, rejectedPluginIds } = detectOptionalApis(app);
    if (linkColorer === undefined) {
      const note =
        rejectedPluginIds.length > 0
          ? "Link Colorer is loaded but its color API was rejected (unexpected shape/version); suggestions keep the default color."
          : null;
      return { map: EMPTY_MAP, note };
    }

    const useMarkdownLinkFormat = options.useMarkdownLinkFormat ?? false;
    const resolver =
      options.source === "cachedOnly"
        ? createCachedOnlyColorResolver(linkColorer, useMarkdownLinkFormat)
        : createPeerColorResolver(
            linkColorer,
            (options.isDarkTheme ?? defaultIsDarkTheme)(),
            useMarkdownLinkFormat,
          );
    const map = new Map<string, string>();
    for (const word of words) {
      const color = resolver.resolve(word);
      if (color !== undefined && isSafeCssColor(color)) {
        map.set(word.value, color);
      }
    }
    return { map, note: resolver.note };
  } catch (e) {
    return {
      map: EMPTY_MAP,
      note: `Link Colorer detection failed (${describeError(e)}); suggestions keep the default color.`,
    };
  }
}

/**
 * The inline style attribute for a suggestion row's text element, or undefined
 * to render exactly as before. Applied as `style="color: ..."` on the row so
 * it matches Link Colorer's editor-side inline color (its own `!important`
 * inline styles defeat class-level CSS).
 */
export function suggestionRowColorStyleAttr(
  color: string | undefined,
): { style: string } | undefined {
  if (color === undefined || !isSafeCssColor(color)) {
    return undefined;
  }
  return { style: `color: ${color}` };
}
