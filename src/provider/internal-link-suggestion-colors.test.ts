import { describe, expect, it } from "@jest/globals";
import {
  buildInternalLinkSuggestionColors,
  linkTextFromColorCacheKey,
  suggestionRowColorStyleAttr,
  type InternalLinkSuggestionColorInput,
} from "./internal-link-suggestion-colors";

const LC_CACHE_KEY = "vibrant-dark-r0-5381-70-90-60-75-random-chapter - t1";
const LC_FORMAT_KEY = "vibrant-dark-r0-5381-70-90-60-75-random-chapter|t1";

function lcKey(theme: string): string {
  return `vibrant-${theme}-r0-5381-70-90-60-75-random-chapter - t1`;
}

function word(
  overrides: Partial<InternalLinkSuggestionColorInput> = {},
): InternalLinkSuggestionColorInput {
  return {
    value: "Chapter - T1",
    createdPath: "novel/chapter-t1.md",
    phantom: false,
    ...overrides,
  };
}

/** A peer shape detectOptionalApis accepts: getLinkColorMap is the required member. */
function peerWith(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    getLinkColorMap: () => new Map(),
    ...overrides,
  };
}

function appWith(pluginInstance: unknown): unknown {
  return {
    plugins: { plugins: { "link-colorer": pluginInstance } },
  };
}

/** Counts property reads on `app` so tests can assert zero detection cost. */
function spyApp(): { app: unknown; get accessCount(): number } {
  let accesses = 0;
  const app = new Proxy(
    {},
    {
      get(_target, prop) {
        accesses++;
        if (prop === "plugins") {
          return undefined;
        }
        return undefined;
      },
    },
  );
  return {
    app,
    get accessCount() {
      return accesses;
    },
  };
}

describe("buildInternalLinkSuggestionColors", () => {
  describe("when the setting is off", () => {
    it("does no peer detection and returns an empty map", () => {
      const { app, accessCount } = spyApp();
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: false,
      });
      expect(accessCount).toBe(0);
      expect(result.map.size).toBe(0);
      expect(result.note).toBeNull();
    });
  });

  describe("when the peer has no words to color", () => {
    it("does no peer detection for an empty word list", () => {
      const { app, accessCount } = spyApp();
      const result = buildInternalLinkSuggestionColors(app, [], {
        enabled: true,
      });
      expect(accessCount).toBe(0);
      expect(result.map.size).toBe(0);
    });
  });

  describe("when the peer exposes getColorForLinkText", () => {
    it("applies the exact peer color for the suggestion row", () => {
      const app = appWith(
        peerWith({
          getColorForLinkText: (text: string) =>
            text === "Chapter - T1" ? "#8000ff" : undefined,
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#8000ff");
      expect(result.note).toBeNull();
      // The row applies the resolved color as an inline style attribute.
      expect(
        suggestionRowColorStyleAttr(result.map.get("Chapter - T1")),
      ).toEqual({
        style: "color: #8000ff",
      });
    });
  });

  describe("fallback chain order", () => {
    it("prefers getColorForLinkText over the target map and cache inversion", () => {
      const app = appWith(
        peerWith({
          getColorForLinkText: () => "#exact",
          getTargetColorMap: () => ({ "novel/chapter-t1.md": "#target" }),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#exact");
    });

    it("falls back to the target map when getColorForLinkText is absent", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () =>
            new Map([["novel/chapter-t1.md", "#target"]]),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#target");
    });

    it("matches the target map by value when the resolved path misses", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () => ({ "chapter - t1": "#by-value" }),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#by-value");
    });

    it("skips the target-path key for phantom words (createdPath is the mentioning file)", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () => ({ "other-file.md": "#wrong-file" }),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ phantom: true })],
        { enabled: true, isDarkTheme: () => true },
      );
      // "other-file.md" is the mentioning file, not a target: value lookup
      // misses, so resolution falls through to cache-key inversion.
      expect(result.map.get("Chapter - T1")).toBe("#inverted");
    });

    it("falls back to cache-key inversion when both exact APIs are absent", () => {
      const app = appWith(
        peerWith({
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#inverted");
    });

    it("prefers the cache-key entry matching the current theme", () => {
      const app = appWith(
        peerWith({
          getLinkColorMap: () =>
            new Map([
              [lcKey("light"), "#light-color"],
              [lcKey("dark"), "#dark-color"],
            ]),
        }),
      );
      const dark = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      const light = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => false,
      });
      expect(dark.map.get("Chapter - T1")).toBe("#dark-color");
      expect(light.map.get("Chapter - T1")).toBe("#light-color");
    });

    it("keys the inversion by the lowercased link text", () => {
      const app = appWith(
        peerWith({
          getLinkColorMap: () =>
            new Map([["vibrant-light-r0-1-2-3-random-chapter one", "#c0ffee"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ value: "Chapter One", createdPath: "novel/x.md" })],
        { enabled: true, isDarkTheme: () => false },
      );
      expect(result.map.get("Chapter One")).toBe("#c0ffee");
    });
  });

  describe("graceful degradation", () => {
    it("stays silent (no note) when the peer is absent or disabled", () => {
      const result = buildInternalLinkSuggestionColors({}, [word()], {
        enabled: true,
      });
      expect(result.map.size).toBe(0);
      expect(result.note).toBeNull();
    });

    it("emits a single-line note when the peer API is rejected", () => {
      // Missing the required getLinkColorMap/getTextColorMap member.
      const app = appWith({ getColorForLinkText: () => "#000" });
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
      });
      expect(result.map.size).toBe(0);
      expect(result.note).not.toBeNull();
      expect(result.note?.includes("\n")).toBe(false);
    });

    it("survives a throwing peer with at most one note", () => {
      const throwing = () => {
        throw new Error("peer unloaded");
      };
      const app = appWith(
        peerWith({
          getColorForLinkText: throwing,
          getTargetColorMap: throwing,
          getLinkColorMap: throwing,
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word(), word({ value: "Second" })],
        { enabled: true, isDarkTheme: () => true },
      );
      expect(result.map.size).toBe(0);
      expect(result.note).not.toBeNull();
      expect(result.note?.includes("\n")).toBe(false);
    });

    it("does not leak colors between passes (no retention)", () => {
      const colored = appWith(
        peerWith({ getColorForLinkText: () => "#pass-one" }),
      );
      const broken = appWith(
        peerWith({
          getColorForLinkText: () => {
            throw new Error("gone");
          },
        }),
      );
      const first = buildInternalLinkSuggestionColors(colored, [word()], {
        enabled: true,
      });
      const second = buildInternalLinkSuggestionColors(broken, [word()], {
        enabled: true,
      });
      expect(first.map.get("Chapter - T1")).toBe("#pass-one");
      expect(second.map.get("Chapter - T1")).toBeUndefined();
    });

    it("drops colors that would inject into the style attribute", () => {
      const app = appWith(
        peerWith({
          getColorForLinkText: () => `red; background: url(//evil)`,
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
      });
      expect(result.map.get("Chapter - T1")).toBeUndefined();
      expect(
        suggestionRowColorStyleAttr(`red; background: url(//evil)`),
      ).toBeUndefined();
    });
  });

  describe("suggestionRowColorStyleAttr", () => {
    it("accepts plain css colors", () => {
      expect(suggestionRowColorStyleAttr("#a1b2c3")).toEqual({
        style: "color: #a1b2c3",
      });
      expect(suggestionRowColorStyleAttr("rgb(255, 0, 0)")).toEqual({
        style: "color: rgb(255, 0, 0)",
      });
      expect(suggestionRowColorStyleAttr("var(--link-color)")).toEqual({
        style: "color: var(--link-color)",
      });
    });

    it("returns undefined when there is no color", () => {
      expect(suggestionRowColorStyleAttr(undefined)).toBeUndefined();
      expect(suggestionRowColorStyleAttr("")).toBeUndefined();
    });
  });

  describe("linkTextFromColorCacheKey", () => {
    it("extracts the text tail from the verified Link Colorer 2.0.8 key format", () => {
      expect(linkTextFromColorCacheKey(LC_FORMAT_KEY)).toBe("chapter|t1");
    });

    it("returns undefined for unrecognized keys", () => {
      expect(linkTextFromColorCacheKey("some-other-format")).toBeUndefined();
    });
  });
});
