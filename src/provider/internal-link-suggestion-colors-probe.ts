/**
 * Peer-facing lookup primitives shared by every resolution mode of
 * `internal-link-suggestion-colors.ts`: the per-word input shape, editor-key
 * and probe-text derivation, the safe-CSS color filter, and the defensive
 * Map-or-record readers for values that cross the plugin boundary. Kept in
 * their own module so both resolver factories and the helper's builder stay
 * under the 500-line file cap. Nothing here talks to the peer — pure reads of
 * values the peer or the word list provides.
 */

export interface InternalLinkSuggestionColorInput {
  /** The completion text displayed on the suggestion row. */
  readonly value: string;
  /** Resolved target path (for resolved words; the mentioning file for phantoms). */
  readonly createdPath: string;
  /** True for unresolved (phantom) links: `createdPath` is not a target key then. */
  readonly phantom: boolean;
}

export const EMPTY_MAP: ReadonlyMap<string, string> = new Map();

/**
 * Colors are interpolated into `style="color: ..."`, so only accept values
 * made of safe color tokens (hex, rgb/hsl, percentages, var names). Blocks
 * `;`, quotes, braces, `url(` with schemes etc.
 */
const SAFE_COLOR_PATTERN = /^[\w#(),.%\s-]+$/;

export function isSafeCssColor(color: string): boolean {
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
export function readColorEntries(raw: unknown): ColorEntries | undefined {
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
export function readColorAt(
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

export function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
