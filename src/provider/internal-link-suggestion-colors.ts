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
 * - Probe texts are derived per word shape by `colorProbeTexts`: resolved
 *   words are keyed by the path-derived editor key first (Link Colorer colors
 *   the rendered link by its target text, not by the alias a suggestion row
 *   displays), then the display-text chain as fallback; phantom (unresolved)
 *   words stay display-text keyed. All three stages below probe the same
 *   ordered list.
 * - Resolution fallback chain per suggestion value:
 *   `getColorForLinkText(text)` (exact) → `getTargetColorMap()` (exact) →
 *   cache-key inversion of `getTextColorMap()` (heuristic, last resort).
 *   Inversion runs only for peers without a usable target map: when
 *   `getTargetColorMap` exists it is keyed by the same cleaned link texts
 *   the inversion would recover from the cache-key tails, so the inversion
 *   walk (O(peer map size) per pass) could only surface colors for texts LC
 *   never colored — it is skipped. It still runs for peers lacking the
 *   method and, preserving broken-peer degradation, when the target map
 *   threw this pass.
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
 * The editor-side key Link Colorer colors a resolved link by, derived from the
 * word's target path. Editor key facts (verified against LC 2.0.8 source):
 * `getColor` cleans text with optional prefix-strip + `trim().toLowerCase()`
 * and never touches file extensions — the link target is used exactly as
 * written in the document. Wiki links (`[[Folder/Note|alias]]`, and the wiki
 * text VC inserts) never carry the extension, while markdown-format links
 * (`[alias](Folder/Note.md)`) keep `.md`. VC decides that format per pass via
 * its `useWikiLinks` setting, so `useMarkdownLinkFormat` mirrors it.
 */
export function editorLinkKeyFromPath(
  createdPath: string,
  useMarkdownLinkFormat: boolean,
): string | undefined {
  const cleaned = createdPath.trim().toLowerCase();
  if (cleaned.length === 0) {
    return undefined;
  }
  if (useMarkdownLinkFormat || !cleaned.endsWith(".md")) {
    return cleaned;
  }
  return cleaned.slice(0, -".md".length);
}

/**
 * Ordered texts to probe the peer with, per word shape.
 *
 * The first entry must be the exact text Link Colorer colors the rendered
 * link by: its `getColorForLinkText` answers a (predicted) color for *any*
 * non-empty text, so a shape-mismatched first probe would win and the later
 * probes would never fire — the alias and folder-qualified display-text bug.
 *
 * - Phantom (unresolved) words: colored by display text in the editor; the
 *   unchanged value chain.
 * - Resolved words: path-derived editor key first, then the old display-text
 *   chain (`value` → lowercase `value`) as fallback, duplicates removed.
 */
export function colorProbeTexts(
  word: InternalLinkSuggestionColorInput,
  useMarkdownLinkFormat: boolean,
): readonly string[] {
  const probes: string[] = [];
  const push = (text: string): void => {
    if (text.length > 0 && !probes.includes(text)) {
      probes.push(text);
    }
  };
  if (!word.phantom) {
    push(editorLinkKeyFromPath(word.createdPath, useMarkdownLinkFormat) ?? "");
  }
  push(word.value);
  push(word.value.toLowerCase());
  return probes;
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
    // also answers display texts, so probe order carries the correctness.
    const probes = colorProbeTexts(word, useMarkdownLinkFormat);

    // 1. Exact primitive: color for the probe texts in order.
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

    // 2. Optional target map: LC's keys are cleaned link text (verified:
    //    never a vault path), so the same probe list applies.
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
  options: {
    enabled: boolean;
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

    const resolver = createPeerColorResolver(
      linkColorer,
      (options.isDarkTheme ?? defaultIsDarkTheme)(),
      options.useMarkdownLinkFormat ?? false,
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
