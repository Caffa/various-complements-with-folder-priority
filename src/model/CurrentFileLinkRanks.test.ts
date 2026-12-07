import { describe, expect, it } from "@jest/globals";
import {
  computeRankStampDeltas,
  emptyCurrentFileLinkRanks,
  extractCurrentFileLinkRanks,
  type CurrentFileLinkRanks,
} from "./CurrentFileLinkRanks";

describe("extractCurrentFileLinkRanks", () => {
  it("picks the max offset per key when a link appears multiple times", () => {
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) =>
          p === "Notes/A.md" ? { path: p } : null,
      },
      metadataCache: {
        resolvedLinks: { "Notes/A.md": { "Notes/B.md": 3 } },
        unresolvedLinks: { "Notes/A.md": { Ghost: 2 } },
        getFileCache: () => ({
          links: [
            {
              link: "B",
              position: { start: { offset: 10 } },
            },
            {
              link: "B",
              position: { start: { offset: 50 } },
            },
            {
              link: "B",
              position: { start: { offset: 30 } },
            },
            {
              link: "Ghost",
              position: { start: { offset: 70 } },
            },
            {
              link: "Ghost",
              position: { start: { offset: 20 } },
            },
          ],
        }),
        getFirstLinkpathDest: (link: string) =>
          link === "B" ? { path: "Notes/B.md" } : null,
      },
    };

    const snapshot = extractCurrentFileLinkRanks(app, "Notes/A.md");

    expect(snapshot.targets).toStrictEqual(new Map([["Notes/B.md", 3]]));
    expect(snapshot.unresolvedNames).toStrictEqual(new Map([["ghost", 2]]));
    expect(snapshot.targetOffsets).toStrictEqual(new Map([["Notes/B.md", 50]]));
    expect(snapshot.unresolvedNameOffsets).toStrictEqual(
      new Map([["ghost", 70]]),
    );
  });

  it("buckets resolved links by target path and unresolved links by lowercased name", () => {
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) => ({ path: p }),
      },
      metadataCache: {
        resolvedLinks: { "A.md": { "B.md": 1 } },
        unresolvedLinks: { "A.md": { "MiXeD Case": 1 } },
        getFileCache: () => ({
          links: [
            { link: "B", position: { start: { offset: 0 } } },
            { link: "Mixed CASE", position: { start: { offset: 5 } } },
          ],
        }),
        getFirstLinkpathDest: (link: string) =>
          link === "B" ? { path: "B.md" } : null,
      },
    };

    const snapshot = extractCurrentFileLinkRanks(app, "A.md");

    expect(snapshot.targetOffsets.has("B.md")).toBe(true);
    expect(snapshot.unresolvedNameOffsets).toStrictEqual(
      new Map([["mixed case", 5]]),
    );
  });

  it("yields empty maps for an old 2-field app mock without getFileCache", () => {
    const app = {
      vault: {},
      metadataCache: {
        resolvedLinks: { "A.md": { "B.md": 2 } },
        unresolvedLinks: { "A.md": { ghost: 1 } },
      },
    };

    const snapshot = extractCurrentFileLinkRanks(app, "A.md");

    expect(snapshot.targets).toStrictEqual(new Map([["B.md", 2]]));
    expect(snapshot.unresolvedNames).toStrictEqual(new Map([["ghost", 1]]));
    expect(snapshot.targetOffsets.size).toBe(0);
    expect(snapshot.unresolvedNameOffsets.size).toBe(0);
  });

  it("yields empty maps when path is null or the file is unknown", () => {
    const app = {
      vault: { getAbstractFileByPath: () => null },
      metadataCache: {
        resolvedLinks: { "A.md": { "B.md": 2 } },
        unresolvedLinks: {},
      },
    };

    expect(extractCurrentFileLinkRanks(app, null)).toStrictEqual(
      emptyCurrentFileLinkRanks(),
    );
    expect(
      extractCurrentFileLinkRanks(app, "Unknown.md").targetOffsets.size,
    ).toBe(0);
  });
});

function snapshot(
  targets: [string, number][],
  targetOffsets: [string, number][],
  unresolvedNames: [string, number][] = [],
  unresolvedNameOffsets: [string, number][] = [],
): CurrentFileLinkRanks {
  return {
    targets: new Map(targets),
    targetOffsets: new Map(targetOffsets),
    unresolvedNames: new Map(unresolvedNames),
    unresolvedNameOffsets: new Map(unresolvedNameOffsets),
  };
}

describe("computeRankStampDeltas", () => {
  it("reports keys appearing in only one snapshot", () => {
    const prev = snapshot(
      [
        ["B.md", 1],
        ["C.md", 1],
      ],
      [
        ["B.md", 10],
        ["C.md", 10],
      ],
      [["ghost", 1]],
      [["ghost", 5]],
    );
    const next = snapshot([["B.md", 1]], [["B.md", 10]], [], []);

    const delta = computeRankStampDeltas(prev, next);

    expect(delta.changedTargetPaths).toStrictEqual(new Set(["C.md"]));
    expect(delta.changedUnresolvedNames).toStrictEqual(new Set(["ghost"]));
  });

  it("reports offset-only changes as changed", () => {
    const prev = snapshot([["B.md", 1]], [["B.md", 10]]);
    const next = snapshot([["B.md", 1]], [["B.md", 99]]);

    const delta = computeRankStampDeltas(prev, next);

    expect(delta.changedTargetPaths).toStrictEqual(new Set(["B.md"]));
    expect(delta.changedUnresolvedNames.size).toBe(0);
  });

  it("reports nothing when snapshots match", () => {
    const prev = snapshot(
      [["B.md", 1]],
      [["B.md", 10]],
      [["ghost", 1]],
      [["ghost", 5]],
    );
    const next = snapshot(
      [["B.md", 2]],
      [["B.md", 10]],
      [["ghost", 4]],
      [["ghost", 5]],
    );

    const delta = computeRankStampDeltas(prev, next);

    expect(delta.changedTargetPaths.size).toBe(0);
    expect(delta.changedUnresolvedNames.size).toBe(0);
  });

  it("treats an undefined prev as an empty snapshot", () => {
    const next = snapshot([["B.md", 1]], [["B.md", 10]], [["ghost", 1]], []);

    const delta = computeRankStampDeltas(undefined, next);

    expect(delta.changedTargetPaths).toStrictEqual(new Set(["B.md"]));
    expect(delta.changedUnresolvedNames).toStrictEqual(new Set(["ghost"]));
  });
});
