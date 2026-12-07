import { describe, expect, it, jest } from "@jest/globals";
import {
  emptyCurrentFileLinkRanks,
  type CurrentFileLinkRanks,
} from "../model/CurrentFileLinkRanks";
import {
  repairAnnotationStamps,
  type AnnotationStampRepairDeps,
} from "./annotation-stamp-repair";

type FakeStampWord = {
  fileTier?: boolean;
  lastLinkOffset?: number;
  fileTierFrequency?: number;
};

function demoteWord(word: FakeStampWord): void {
  word.fileTier = false;
  word.lastLinkOffset = undefined;
  word.fileTierFrequency = undefined;
}

function createDeps(snap?: CurrentFileLinkRanks) {
  const state = { enabled: true, unloaded: false };
  // Fake word registry the fake demote applies to, mirroring the real
  // provider's write-side demotion of stamps whose keys vanished.
  const targetWords = new Map<string, FakeStampWord[]>();
  const nameWords = new Map<string, FakeStampWord[]>();
  const demote = jest.fn(
    (targetKeys: ReadonlySet<string>, nameKeys: ReadonlySet<string>) => {
      for (const key of targetKeys) {
        for (const word of targetWords.get(key) ?? []) {
          demoteWord(word);
        }
      }
      for (const key of nameKeys) {
        for (const word of nameWords.get(key) ?? []) {
          demoteWord(word);
        }
      }
    },
  );
  const restamp = jest.fn(
    (_activePath: string | null, _force?: boolean) => snap,
  );
  const restampActive = jest.fn();
  const deps: AnnotationStampRepairDeps = {
    provider: {
      restampCurrentFileRank: restamp,
      demoteStaleStampKeys: demote,
    },
    restampActive,
    isEnabled: () => state.enabled,
    isUnloaded: () => state.unloaded,
  };
  return {
    deps,
    restamp,
    demote,
    restampActive,
    targetWords,
    nameWords,
    state,
  };
}

describe("annotation stamp repair", () => {
  it("demotes captured keys absent from the live snapshot (targets + names)", () => {
    const { deps, demote, targetWords, nameWords } = createDeps(
      emptyCurrentFileLinkRanks(),
    );
    const targetWord: FakeStampWord = {
      fileTier: true,
      lastLinkOffset: 5,
      fileTierFrequency: 2,
    };
    const nameWord: FakeStampWord = { fileTier: true, lastLinkOffset: 9 };
    targetWords.set("A.md", [targetWord]);
    nameWords.set("ghost", [nameWord]);
    const captured = {
      currentFileTargets: new Map([["A.md", 1]]),
      currentFileTargetOffsets: new Map([
        ["A.md", 10],
        ["C.md", 20],
      ]),
      currentFileUnresolvedNames: new Map([["ghost", 2]]),
      currentFileUnresolvedNameOffsets: new Map([["ghost", 30]]),
    };

    repairAnnotationStamps(deps, "Notes/A.md", captured);

    expect(demote).toHaveBeenCalledWith(
      new Set(["A.md", "C.md"]),
      new Set(["ghost"]),
    );
    expect(targetWord.fileTier).toBe(false);
    expect(targetWord.lastLinkOffset).toBeUndefined();
    expect(targetWord.fileTierFrequency).toBeUndefined();
    expect(nameWord.fileTier).toBe(false);
    expect(nameWord.lastLinkOffset).toBeUndefined();
  });

  it("touches nothing for keys still live, and is skipped when disabled, unloaded, or missing inputs", () => {
    const snap = emptyCurrentFileLinkRanks();
    snap.targets.set("A.md", 1);
    snap.targetOffsets.set("A.md", 10);
    snap.unresolvedNames.set("ghost", 2);
    snap.unresolvedNameOffsets.set("ghost", 30);
    const live = createDeps(snap);
    const captured = {
      currentFileTargets: new Map([["A.md", 1]]),
      currentFileTargetOffsets: new Map([["A.md", 10]]),
      currentFileUnresolvedNames: new Map([["ghost", 2]]),
      currentFileUnresolvedNameOffsets: new Map([["ghost", 30]]),
    };

    repairAnnotationStamps(live.deps, "Notes/A.md", captured);

    expect(live.demote).not.toHaveBeenCalled();
    expect(live.restampActive).toHaveBeenCalledTimes(1);

    const disabled = createDeps();
    disabled.state.enabled = false;
    repairAnnotationStamps(disabled.deps, "Notes/A.md", captured);

    const unloaded = createDeps();
    unloaded.state.unloaded = true;
    repairAnnotationStamps(unloaded.deps, "Notes/A.md", captured);

    const noPath = createDeps();
    repairAnnotationStamps(noPath.deps, null, captured);

    const noRankData = createDeps();
    repairAnnotationStamps(noRankData.deps, "Notes/A.md", undefined);

    for (const skipped of [disabled, unloaded, noPath, noRankData]) {
      expect(skipped.restamp).not.toHaveBeenCalled();
      expect(skipped.demote).not.toHaveBeenCalled();
      expect(skipped.restampActive).not.toHaveBeenCalled();
    }
  });

  it("stamps with the captured path and force, then replays the active restamp", () => {
    const { deps, restamp, demote, restampActive } = createDeps(
      emptyCurrentFileLinkRanks(),
    );
    const captured = { currentFileTargets: new Map([["A.md", 1]]) };

    repairAnnotationStamps(deps, "Notes/A.md", captured);

    expect(restamp).toHaveBeenCalledTimes(1);
    expect(restamp).toHaveBeenCalledWith("Notes/A.md", true);
    expect(restampActive).toHaveBeenCalledTimes(1);
    expect(demote.mock.invocationCallOrder[0]).toBeLessThan(
      restampActive.mock.invocationCallOrder[0],
    );
  });

  it("returns early without restamp when the provider reports no snapshot", () => {
    const { deps, restamp, demote, restampActive } = createDeps(undefined);
    const captured = { currentFileTargets: new Map([["A.md", 1]]) };

    repairAnnotationStamps(deps, "Notes/A.md", captured);

    expect(restamp).toHaveBeenCalledTimes(1);
    expect(demote).not.toHaveBeenCalled();
    expect(restampActive).not.toHaveBeenCalled();
  });
});
