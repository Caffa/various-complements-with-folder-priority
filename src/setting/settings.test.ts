import { describe, expect, it, jest } from "@jest/globals";
import { DEFAULT_SETTINGS } from "./settings";

// settings.ts imports runtime members (PluginSettingTab, Notice, SettingGroup,
// Platform) from "obsidian", whose npm package ships types only. A virtual
// module mock keeps this test loadable; esbuild-jest's babel pass hoists it.
jest.mock(
  "obsidian",
  () => ({
    Notice: class {},
    PluginSettingTab: class {},
    SettingGroup: class {},
    Platform: { isMacOS: true, isMobile: false },
  }),
  { virtual: true },
);

describe("DEFAULT_SETTINGS", () => {
  it("defaults colorizeInternalLinkSuggestions to false", () => {
    expect(DEFAULT_SETTINGS.colorizeInternalLinkSuggestions).toBe(false);
  });

  it("defaults colorizeInternalLinkSuggestionsSource to 'any'", () => {
    expect(DEFAULT_SETTINGS.colorizeInternalLinkSuggestionsSource).toBe("any");
  });
});
