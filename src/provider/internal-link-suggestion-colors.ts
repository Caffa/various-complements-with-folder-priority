import {
  detectOptionalApis,
  type LinkColorApiLike,
} from "../../shared-core/types";

/**
 * Consumes Link Colorer's color API to paint internal-link suggestions the
 * same color the peer paints the matching link in the editor.
 *
 * Contract (see shared-core/INTEGRATION.md §2-§3):
 * - Everything here is per-pass: detect the peer, build one value -> color
 *   map for this pass's words, and hold nothing. A stale color is worse than
 *   no color.
 * - Resolution fallback chain per suggestion value:
 *   `getColorForLinkText(text)` (exact) → `getTargetColorMap()` (exact) →
 *   cache-key inversion of `getTextColorMap()` (heuristic, last resort).
 * - All peer access is wrapped; any failure degrades to default rendering
 *   with at most one debug note per pass.
 * - No `vault.getMarkdownFiles()`, no vault scans, no detection result cached
 *   across passes.
 */

export interface InternalLinkSuggestionColorInput {
  /** The completion text displayed on the suggestion row. */
  readonly value: string;
  /** Resolved target path (for resolved words; the mentioning file for phantoms). */
  readonly createdPath: string;
  /** True for unresolved (phantom) links: `createdPath` is not a target key then. */
  readonly phantom: boolean;
}

export interface InternalLinkSuggestionColors {
  /** value -> CSS color. Missing/unsafe colors mean "render with the theme default". */
  readonly map: ReadonlyMap<string, string>;
  /**
   * At most one debug line per pass explaining a degraded state, or null when
   * the peer is simply absent (the normal case — stays silent).
   */
  readonly note: string | null;
}

/**
 * Link Colorer encodes the link text as the tail of its internal cache key:
 * `${palette}-${theme}-r${cssChange}-${seed}-${ranges}-${mode}-${text}`, e.g.
 * `vibrant-dark-r0-5381-70-90-60-75-random-chapter|t1` (verified 2.0.8; same
 * separator as shared-core/example-consumer.ts `COLOR_CACHE_KEY_SEPARATOR`).
 * A future version may change it — inversion then returns nothing and words
 * simply render with the default color.
 */
const COLOR_CACHE_KEY_SEPARATOR = "-random-";

const EMPTY_MAP: ReadonlyMap<string, string> = new Map();

/**
 * Colors are interpolated into `style="color: ..."`, so only accept values
 * made of safe color tokens (hex, rgb/hsl, percentages, var names). Blocks
 * `;`, quotes, braces, `url(` with schemes etc.
 */
const SAFE_COLOR_PATTERN = /^[\w#(),.%\s-]+$/;

function isSafeCssColor(color: string): boolean {
  return color.length > 0 && SAFE_COLOR_PATTERN.test(color);
}

type ColorEntries = ReadonlyArray<readonly [string, string]>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Normalizes the peer's map-or-record returns defensively. The typed contract
 * (shared-core) says `ReadonlyMap`, the peer repo contract says
 * `Record<string, string>` — both accepted without guessing which one a given
 * build exposes. Returns undefined when the value is neither.
 */
function readColorEntries(raw: unknown): ColorEntries | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  // Map-like (covers Map from any realm): get + size, iterate via forEach.
  if (typeof raw["get"] === "function" && typeof raw["size"] === "number") {
    const entries: Array<readonly [string, string]> = [];
    const forEach = raw["forEach"];
    if (typeof forEach !== "function") {
      return [];
    }
    forEach.call(raw, (value: unknown, key: unknown) => {
      if (typeof key === "string" && typeof value === "string") {
        entries.push([key, value]);
      }
    });
    return entries;
  }

  // Plain record: own enumerable string keys.
  const entries: Array<readonly [string, string]> = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      entries.push([key, value]);
    }
  }
  return entries;
}

/**
 * Reads one color from the peer's map-or-record without copying it.
 * `undefined` when the value or any key lookup is absent/unsafe.
 */
function readColorAt(
  raw: unknown,
  keys: readonly string[],
): string | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const get = typeof raw["get"] === "function" ? raw["get"] : undefined;
  for (const key of keys) {
    if (get !== undefined) {
      const viaGet = get.call(raw, key) as unknown;
      if (typeof viaGet === "string" && isSafeCssColor(viaGet)) {
        return viaGet;
      }
    }
    const viaProp = Object.prototype.hasOwnProperty.call(raw, key)
      ? (raw[key] as unknown)
      : undefined;
    if (typeof viaProp === "string" && isSafeCssColor(viaProp)) {
      return viaProp;
    }
  }
  return undefined;
}

/** Best-effort: recover the link text from a Link Colorer cache key. */
export function linkTextFromColorCacheKey(key: string): string | undefined {
  const index = key.lastIndexOf(COLOR_CACHE_KEY_SEPARATOR);
  if (index < 0) {
    return undefined;
  }
  const text = key.slice(index + COLOR_CACHE_KEY_SEPARATOR.length);
  return text.length === 0 ? undefined : text;
}

/**
 * Inverts the peer's internal cache-key -> color map into text -> color.
 *
 * Theme is part of the key (a vault viewed in both themes holds two entries
 * per text), so entries whose key head mentions the current theme win over
 * first-seen entries. Only invoked when the exact APIs are unavailable.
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
    const separatorIndex = key.indexOf(COLOR_CACHE_KEY_SEPARATOR);
    if (
      separatorIndex >= 0 &&
      key.slice(0, separatorIndex).includes(themeTag) &&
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
function createPeerColorResolver(api: LinkColorApiLike, isDark: boolean) {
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
    // 1. Exact primitive: color for the rendered text.
    if (!exactBroken) {
      const exact = api.getColorForLinkText;
      if (exact !== undefined) {
        try {
          const color = exact(word.value);
          if (color !== undefined && isSafeCssColor(color)) {
            return color;
          }
        } catch (e) {
          exactBroken = true;
          setNote(
            `Link Colorer getColorForLinkText failed (${describeError(e)}); falling back.`,
          );
        }
      }
    }

    // 2. Optional target map: target path (resolved) or text (phantom) keys.
    if (!targetBroken && api.getTargetColorMap !== undefined) {
      try {
        if (!targetRead) {
          targetRaw = api.getTargetColorMap();
          targetRead = true;
        }
        const keys = word.phantom
          ? [word.value, word.value.toLowerCase()]
          : [word.createdPath, word.value, word.value.toLowerCase()];
        const color = readColorAt(targetRaw, keys);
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

    // 3. Cache-key inversion (heuristic, verified for Link Colorer 2.0.8).
    if (!inversionBroken) {
      try {
        inverted ??= invertColorCacheByLinkText(api.getTextColorMap(), isDark);
        return (
          inverted.get(word.value.toLowerCase()) ?? inverted.get(word.value)
        );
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

function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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
  options: { enabled: boolean; isDarkTheme?: () => boolean },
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

    const resolver = createPeerColorResolver(
      linkColorer,
      (options.isDarkTheme ?? defaultIsDarkTheme)(),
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
