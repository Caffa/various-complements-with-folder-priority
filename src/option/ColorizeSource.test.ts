import { describe, expect, it } from "@jest/globals";
import { ColorizeSource } from "./ColorizeSource";

describe("ColorizeSource", () => {
  it("exposes the exact stored values of the dropdown", () => {
    expect(ColorizeSource.values().map((x) => x.name)).toEqual([
      "any",
      "cachedOnly",
    ]);
  });

  it("falls back to 'any' for unknown stored values (migration-free read)", () => {
    expect(ColorizeSource.fromName("any").name).toBe("any");
    expect(ColorizeSource.fromName("cachedOnly").name).toBe("cachedOnly");
    expect(ColorizeSource.fromName("garbage-from-old-data-json").name).toBe(
      "any",
    );
  });
});
