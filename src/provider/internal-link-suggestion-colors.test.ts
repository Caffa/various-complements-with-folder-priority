import { describe, expect, it } from "@jest/globals";
import {
  buildInternalLinkSuggestionColors,
  colorProbeTexts,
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
    it("prefers the target map over getColorForLinkText and cache inversion", () => {
      let exactCalls = 0;
      const app = appWith(
        peerWith({
          getColorForLinkText: () => {
            exactCalls++;
            return "#exact";
          },
          getTargetColorMap: () => new Map([["novel/chapter-t1", "#target"]]),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#target");
      expect(exactCalls).toBe(0);
    });

    it("does not let a probe-1 prediction from getColorForLinkText preempt an exact target-map hit on probe 3", () => {
      let exactCalls = 0;
      const app = appWith(
        peerWith({
          // Like the real Link Colorer, this exact API predicts a
          // non-undefined color for every non-empty text.
          getColorForLinkText: (text: string) => {
            exactCalls++;
            return text === "novel/chapter-t1"
              ? "#predicted-path"
              : "#predicted";
          },
          getTargetColorMap: () =>
            new Map([["chapter - t1", "#pinned-basename"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      // word() probes ["novel/chapter-t1", "Chapter - T1", "chapter - t1"]:
      // the pinned basename key only matches probe 3, yet the target map
      // must win before the exact API is ever consulted.
      expect(result.map.get("Chapter - T1")).toBe("#pinned-basename");
      expect(exactCalls).toBe(0);
    });

    it("falls back to getColorForLinkText when no probe hits the target map", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getColorForLinkText: () => "#predicted",
          getTargetColorMap: () => new Map([["something-else", "#other"]]),
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      expect(result.map.get("Chapter - T1")).toBe("#predicted");
      // The exact API answers, so the inversion walk stays skipped.
      expect(inversionCalls).toBe(0);
    });

    it("falls back to getColorForLinkText when getTargetColorMap throws", () => {
      let targetCalls = 0;
      const app = appWith(
        peerWith({
          getColorForLinkText: () => "#predicted",
          getTargetColorMap: () => {
            targetCalls++;
            throw new Error("peer unloaded");
          },
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word(), word({ value: "Second" })],
        { enabled: true, isDarkTheme: () => true },
      );
      // The throw latches the target map for the pass — one call across
      // both words — and both words still resolve through the exact API.
      expect(result.map.get("Chapter - T1")).toBe("#predicted");
      expect(result.map.get("Second")).toBe("#predicted");
      expect(result.note).toContain("getTargetColorMap failed");
      expect(targetCalls).toBe(1);
    });

    it("falls back to the target map when getColorForLinkText is absent", () => {
      // Link Colorer's shipped buildTargetColorMap keys by cleaned link text
      // (its cache-key tail), not by target path — wiki keys carry no .md.
      const app = appWith(
        peerWith({
          getTargetColorMap: () => new Map([["novel/chapter-t1", "#target"]]),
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
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getTargetColorMap: () => ({ "other-file.md": "#wrong-file" }),
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ phantom: true })],
        { enabled: true, isDarkTheme: () => true },
      );
      // "other-file.md" is the mentioning file, not a target: value lookup
      // misses. The target map API exists and did not throw, so the O(peer
      // map size) cache-key inversion stage is skipped (follow-up C1) — no
      // last-resort color for a text the target map never answers.
      expect(result.map.get("Chapter - T1")).toBeUndefined();
      expect(inversionCalls).toBe(0);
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

  describe("cache-key inversion gating (stage 3, follow-up C1)", () => {
    it("answers target-map-first resolution without consulting the cache-key map", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getTargetColorMap: () => new Map([["chapter - t1", "#target"]]),
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      // The target map is stage 1 now: it answers on the third probe (the
      // cleaned display text) before the exact API would ever be consulted
      // (absent here), and the O(peer map size) inversion walk never runs.
      expect(result.map.get("Chapter - T1")).toBe("#target");
      expect(inversionCalls).toBe(0);
    });

    it("skips cache-key inversion entirely when the target map answers nothing", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getTargetColorMap: () => new Map([["chapter - t1", "#target"]]),
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        // Probes ("nowhere" / "Nowhere") hit neither target-map key.
        [word({ value: "Nowhere", createdPath: "Nowhere.md" })],
        { enabled: true, isDarkTheme: () => true },
      );
      // Its keys equal the inverted cache-key tails, so allowing the walk
      // could only color texts LC never colored: skipped, default rendering.
      expect(result.map.get("Nowhere")).toBeUndefined();
      expect(inversionCalls).toBe(0);
    });

    it("still runs cache-key inversion when the peer lacks getTargetColorMap", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      // Graceful degradation is unchanged for older LC builds without the
      // optional target map: the last-resort heuristic still applies.
      expect(result.map.get("Chapter - T1")).toBe("#inverted");
      expect(inversionCalls).toBe(1);
    });

    it("still runs cache-key inversion when getTargetColorMap throws", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          getTargetColorMap: () => {
            throw new Error("peer unloaded");
          },
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
      });
      // Broken-peer behavior is preserved: the throw latches the member for
      // the pass and resolution degrades to the inversion heuristic.
      expect(result.map.get("Chapter - T1")).toBe("#inverted");
      expect(inversionCalls).toBe(1);
      expect(result.note).toContain("getTargetColorMap failed");
    });
  });

  describe("source mode cachedOnly (pin-only coloring)", () => {
    it("answers only through the target map, never calling the exact API or the cache-key map", () => {
      let exactCalls = 0;
      let inversionCalls = 0;
      let targetCalls = 0;
      const app = appWith(
        peerWith({
          // A healthy exact API that answers everything: cachedOnly must not
          // ask it, even though it would have predicted a color for every word.
          getColorForLinkText: (text: string) => {
            exactCalls++;
            return "#predicted";
          },
          getTargetColorMap: () => {
            targetCalls++;
            return new Map([["chapter - t1", "#pinned"]]);
          },
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([[LC_CACHE_KEY, "#inverted"]]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
        source: "cachedOnly",
      });
      expect(result.map.get("Chapter - T1")).toBe("#pinned");
      expect(exactCalls).toBe(0);
      expect(inversionCalls).toBe(0);
      // One lazy target-map read per pass.
      expect(targetCalls).toBe(1);
      expect(result.note).toBeNull();
    });

    it("resolves word shapes through their editor keys in the target map", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () =>
            new Map([
              ["notes/stories/note", "#alias-target"],
              ["stories/note", "#qualified"],
              ["my note", "#basename"],
              ["unresolved notion", "#phantom"],
            ]),
          getLinkColorMap: () => new Map(),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [
          word({ value: "al", createdPath: "Notes/Stories/Note.md" }),
          word({ value: "note", createdPath: "stories/note.md" }),
          word({ value: "my note", createdPath: "My Note.md" }),
          word({
            value: "Unresolved Notion",
            createdPath: "mentioning-file.md",
            phantom: true,
          }),
        ],
        { enabled: true, isDarkTheme: () => true, source: "cachedOnly" },
      );
      // The alias row colors by the path-derived editor key, not the display
      // value; phantoms probe the display-text chain.
      expect(result.map.get("al")).toBe("#alias-target");
      expect(result.map.get("note")).toBe("#qualified");
      expect(result.map.get("my note")).toBe("#basename");
      expect(result.map.get("Unresolved Notion")).toBe("#phantom");
    });

    it("probes the markdown-format editor key when VC inserts markdown links", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () => new Map([["stories/note.md", "#md-pinned"]]),
          getLinkColorMap: () => new Map(),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ value: "Al", createdPath: "Stories/Note.md" })],
        {
          enabled: true,
          isDarkTheme: () => true,
          useMarkdownLinkFormat: true,
          source: "cachedOnly",
        },
      );
      expect(result.map.get("Al")).toBe("#md-pinned");
    });

    it("leaves unpinned words uncolored (no map entry, default style)", () => {
      let inversionCalls = 0;
      const app = appWith(
        peerWith({
          // LC answers the exact API for any text, and its cache-key map even
          // holds the word — cachedOnly must still not color it: the peer
          // never pinned this link.
          getColorForLinkText: () => "#predicted",
          getTargetColorMap: () => new Map([["chapter - t1", "#pinned"]]),
          getLinkColorMap: () => {
            inversionCalls++;
            return new Map([
              [
                LC_CACHE_KEY.replace("chapter - t1", "unpinned note"),
                "#inverted",
              ],
            ]);
          },
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ value: "Unpinned Note", createdPath: "Unpinned Note.md" })],
        { enabled: true, isDarkTheme: () => true, source: "cachedOnly" },
      );
      expect(result.map.get("Unpinned Note")).toBeUndefined();
      // The unresolvable word renders exactly as before: no inline style.
      expect(
        suggestionRowColorStyleAttr(result.map.get("Unpinned Note")),
      ).toBeUndefined();
      expect(inversionCalls).toBe(0);
    });

    it("yields an empty map with no note when nothing is pinned yet", () => {
      const app = appWith(
        peerWith({
          getTargetColorMap: () => new Map(),
          getLinkColorMap: () => new Map(),
        }),
      );
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
        source: "cachedOnly",
      });
      expect(result.map.size).toBe(0);
      expect(result.note).toBeNull();
    });

    it("yields an empty map with one single-line note when the member is missing", () => {
      const app = appWith(peerWith({ getLinkColorMap: () => new Map() }));
      const result = buildInternalLinkSuggestionColors(app, [word()], {
        enabled: true,
        isDarkTheme: () => true,
        source: "cachedOnly",
      });
      expect(result.map.size).toBe(0);
      expect(result.note).toContain("getTargetColorMap is not available");
      expect(result.note?.includes("\n")).toBe(false);
    });

    it("latches a throwing target map: one note, one call, empty map", () => {
      let targetCalls = 0;
      const app = appWith(
        peerWith({
          getTargetColorMap: () => {
            targetCalls++;
            throw new Error("peer unloaded");
          },
          getLinkColorMap: () => new Map(),
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word(), word({ value: "Second" })],
        { enabled: true, isDarkTheme: () => true, source: "cachedOnly" },
      );
      expect(result.map.size).toBe(0);
      expect(targetCalls).toBe(1);
      expect(result.note).toContain("getTargetColorMap failed");
      expect(result.note?.includes("\n")).toBe(false);
    });
  });

  describe("color source fallback (migration-free read)", () => {
    it("treats unknown stored source values exactly like the default 'any'", () => {
      const app = appWith(
        peerWith({
          // Only the unpinned word's probe hits the exact API; the pinned
          // word must resolve through the target map, proving the full
          // chain (prediction fallback included) still runs for legacy and
          // unknown setting values — not the cachedOnly chain.
          getColorForLinkText: (text: string) =>
            text === "unpinned note" ? "#exact" : "#other",
          getTargetColorMap: () => new Map([["chapter - t1", "#pinned"]]),
          getLinkColorMap: () => new Map([[LC_CACHE_KEY, "#inverted"]]),
        }),
      );
      const words = [
        word(),
        word({ value: "Unpinned Note", createdPath: "Unpinned Note.md" }),
      ];
      const options = { enabled: true, isDarkTheme: () => true } as const;
      const asAny = buildInternalLinkSuggestionColors(app, words, {
        ...options,
        source: "any",
      });
      const asUndefined = buildInternalLinkSuggestionColors(
        app,
        words,
        options,
      );
      const asUnknown = buildInternalLinkSuggestionColors(app, words, {
        ...options,
        source: "totally-unknown-stored-value",
      });
      const expected: Array<[string, string]> = [
        ["Chapter - T1", "#pinned"],
        ["Unpinned Note", "#exact"],
      ];
      // The default chain (target map first, exact probe after) still runs
      // for the legacy setting values; "any" and unset stay byte-identical.
      expect([...asAny.map.entries()]).toEqual(expected);
      expect([...asUndefined.map.entries()]).toEqual([...asAny.map.entries()]);
      expect(asUndefined.note).toBe(asAny.note);
      expect([...asUnknown.map.entries()]).toEqual([...asAny.map.entries()]);
      expect(asUnknown.note).toBe(asAny.note);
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

  describe("probe text derivation per word shape", () => {
    it("probes the path-derived editor key first for alias words", () => {
      const probes = colorProbeTexts(
        word({ value: "al", createdPath: "Notes/Stories/Note.md" }),
        false,
      );
      expect(probes[0]).toBe("notes/stories/note");
      expect(probes).toEqual(["notes/stories/note", "al"]);
    });

    it("probes the folder-qualified path key over the basename display value", () => {
      const probes = colorProbeTexts(
        word({ value: "note", createdPath: "stories/note.md" }),
        false,
      );
      expect(probes[0]).toBe("stories/note");
    });

    it("probes the markdown-format path key with the .md extension", () => {
      const probes = colorProbeTexts(
        word({ value: "Al", createdPath: "Stories/Note.md" }),
        true,
      );
      expect(probes[0]).toBe("stories/note.md");
    });

    it("strips .md from the wiki key but keeps it for absent extensions", () => {
      const withMd = colorProbeTexts(
        word({ value: "Al", createdPath: "Stories/Note.md" }),
        false,
      );
      const withoutMd = colorProbeTexts(
        word({ value: "Al", createdPath: "Stories/Note" }),
        false,
      );
      expect(withMd[0]).toBe("stories/note");
      expect(withoutMd[0]).toBe("stories/note");
    });

    it("keeps the display-text chain for phantom words", () => {
      const probes = colorProbeTexts(
        word({
          value: "My Note",
          createdPath: "mentioning-file.md",
          phantom: true,
        }),
        false,
      );
      expect(probes).toEqual(["My Note", "my note"]);
    });

    it("dedupes a resolved word whose value already equals its editor key", () => {
      const probes = colorProbeTexts(
        word({ value: "my note", createdPath: "My Note.md" }),
        false,
      );
      expect(probes).toEqual(["my note"]);
    });

    it("prefers the path-derived probe over the display value (alias bug)", () => {
      const app = appWith(
        peerWith({
          getColorForLinkText: (text: string) =>
            text === "notes/stories/note" ? "#path" : "#value-fallback",
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ value: "al", createdPath: "Notes/Stories/Note.md" })],
        { enabled: true, isDarkTheme: () => true },
      );
      expect(result.map.get("al")).toBe("#path");
    });

    it("prefers the markdown .md path probe when VC inserts markdown links", () => {
      const app = appWith(
        peerWith({
          // Like the real peer, this one answers every non-empty text, so the
          // probe order — not lookup misses — decides which color wins.
          getColorForLinkText: (text: string) =>
            text === "stories/note.md" ? "#md" : "#wiki-prediction",
        }),
      );
      const result = buildInternalLinkSuggestionColors(
        app,
        [word({ value: "Al", createdPath: "Stories/Note.md" })],
        {
          enabled: true,
          isDarkTheme: () => true,
          useMarkdownLinkFormat: true,
        },
      );
      expect(result.map.get("Al")).toBe("#md");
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

    it("extracts the tail from strict-full keys (LC's default hash mode)", () => {
      expect(
        linkTextFromColorCacheKey(
          "vibrant-dark-r0-5381-70-90-60-75-strict-full-chapter - t1",
        ),
      ).toBe("chapter - t1");
    });

    it("extracts the tail from phonetic-ipa keys", () => {
      expect(
        linkTextFromColorCacheKey(
          "vibrant-light-r0-5381-70-90-60-75-phonetic-ipa-alias text",
        ),
      ).toBe("alias text");
    });

    it("extracts the tail from strict-acronym keys", () => {
      expect(
        linkTextFromColorCacheKey(
          "vibrant-dark-r0-5381-70-90-60-75-strict-acronym-My Note",
        ),
      ).toBe("My Note");
    });

    it("pins the earliest mode token when the link text itself repeats one", () => {
      expect(
        linkTextFromColorCacheKey(
          "vibrant-dark-r0-5381-70-90-60-75-random-my strict-full note",
        ),
      ).toBe("my strict-full note");
    });

    it("returns undefined for unrecognized keys", () => {
      expect(linkTextFromColorCacheKey("some-other-format")).toBeUndefined();
    });
  });
});
