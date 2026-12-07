import { suggestWords } from "../../src/provider/suggester";
import { FolderRankCache } from "../../src/storage/FolderRankCache";
import { LinkRankIndex } from "../../src/storage/LinkRankIndex";
import { countMatchedCandidates } from "../candidates";
import { createFixture, CURRENT_FILE_PATH, LIMITING_FOLDER } from "../fixtures";
import { makeApp } from "../harness";
import { buildProviderSet, type ProviderVariant } from "../internal-link";

export type Scenario = {
  name: string;
  run: () => { ms: number; candidates?: number; pool?: number };
};

const BASE_QUERIES = ["hu", "ch", "cha", "char"];
const PREFIX_QUERIES = ["ch", "cha", "char"];

export function scenarios(fixture = createFixture()): Scenario[] {
  const { app, appHelper } = makeApp(fixture);
  const index = new LinkRankIndex(app);
  const cache = new FolderRankCache(app, index);
  const rankData = index.getRankData(CURRENT_FILE_PATH, LIMITING_FOLDER);

  // Baseline provider plus (if supported) providers that drop basenames starting
  // with "Char"/"Charapter"-style prefixes. Feature-detected: the option is
  // optional in InternalLinkWordProvider, so an older checkout just ignores it
  // and we log + skip rather than report a bogus candidate drop.
  const providerSet = buildProviderSet(app, appHelper, [
    ["Char", "Chapter"],
    ["Chapter"],
  ]);

  const indexedWordsFor = (variant: ProviderVariant) => ({
    currentFile: {},
    currentVault: {},
    customDictionary: {},
    internalLink: variant.provider.wordsByFirstLetter,
    frontMatter: {},
  });

  const folderPriorityOption = (rd: any) => ({
    folderPriority: {
      enabled: true,
      currentFilePath: CURRENT_FILE_PATH,
      limitingFolder: LIMITING_FOLDER,
      rankData: rd,
      folderRankCache: cache,
    },
  });

  const out: Scenario[] = [];

  // Baseline matrix: query x folder-priority on/off. Unchanged from the
  // original suite so old numbers stay comparable.
  for (const q of BASE_QUERIES) {
    const indexedWords = indexedWordsFor(providerSet.variants[0]);
    // True pre-truncation candidate count: judge() over the raw bucket,
    // not res.length (which is always <= 5).
    const counts = countMatchedCandidates(
      providerSet.variants[0].provider.wordsByFirstLetter,
      q,
    );
    for (const enabled of [false, true]) {
      out.push({
        name: `suggest-keystroke ${q} (fp ${enabled ? "on" : "off"})`,
        run: () => {
          const option = enabled ? folderPriorityOption(rankData) : {};
          const t = performance.now();
          suggestWords(indexedWords, q, 5, option as any);
          return {
            ms: performance.now() - t,
            candidates: counts.matched,
            pool: counts.pool,
          };
        },
      });
    }
  }

  // ignorePrefixes matrix (folder priority on): shows the candidate collapse
  // for prefixes that every "Char - ..." / "Chapter - ..." basename shares.
  for (const variant of providerSet.variants.slice(1)) {
    const indexedWords = indexedWordsFor(variant);
    for (const q of PREFIX_QUERIES) {
      const counts = countMatchedCandidates(
        variant.provider.wordsByFirstLetter,
        q,
      );
      out.push({
        name: `suggest-keystroke ${q} (fp on, ${variant.label})`,
        run: () => {
          const t = performance.now();
          suggestWords(
            indexedWords,
            q,
            5,
            folderPriorityOption(rankData) as any,
          );
          return {
            ms: performance.now() - t,
            candidates: counts.matched,
            pool: counts.pool,
          };
        },
      });
    }
  }

  // Tier-mixed comparator scenario: 50 internalLink candidates whose rank
  // stamps are set, with mixed folder levels/scores and mixed link offsets.
  // 10 are tier-1 (linked from the current file, varying lastLinkOffset and
  // frequency); 40 are non-tier-1 with folder-proximity entries whose scores
  // are deliberately anti-correlated with levels (high score at high level)
  // so the level-vs-score ordering decision is exercised on every comparison.
  // The fixture is hand-built (no LinkRankIndex) so the identical file can be
  // dropped into an older checkout for before/after comparator comparison.
  const TIER_MIXED_N = 50;
  const TIER_MIXED_TIER1 = 10;
  const tierMixedWords: any[] = [];
  const tierMixedTargets = new Map<string, number>();
  const tierMixedTargetOffsets = new Map<string, number>();
  const tierMixedUnresolved = new Map<string, number>();
  const tierMixedUnresolvedOffsets = new Map<string, number>();
  const tierMixedResolvedScores = new Map<
    string,
    { level: number; frequency: number; score: number; rank?: number }
  >();
  const tierMixedFolders = new Map<string, Map<string, number>>();
  for (let i = 0; i < TIER_MIXED_N; i++) {
    const value = `Char ${i}`;
    const path = `Novel/A/Char ${i}.md`;
    tierMixedWords.push({
      value,
      type: "internalLink",
      createdPath: path,
    });
    tierMixedFolders.set(path, new Map([["Novel/A", 1]]));
    if (i < TIER_MIXED_TIER1) {
      // tier-1: later offsets and higher frequencies for lower indices so the
      // offset ordering actually reorders the input order.
      tierMixedTargets.set(path, 1 + (TIER_MIXED_TIER1 - i));
      tierMixedTargetOffsets.set(path, (TIER_MIXED_TIER1 - i) * 100);
    } else {
      // non-tier-1: level = (i - TIER_MIXED_TIER1) % 4; score anti-correlated
      // with level (level 3 carries the highest score).
      const level = (i - TIER_MIXED_TIER1) % 4;
      tierMixedResolvedScores.set(path, {
        level,
        frequency: 1 + level,
        score: 100 - level * 10,
        rank: level,
      });
    }
  }
  tierMixedUnresolved.set("ghost char", 2);
  tierMixedUnresolvedOffsets.set("ghost char", 42);
  const tierMixedRankData = {
    builtForFilePath: CURRENT_FILE_PATH,
    builtForLimitingFolder: LIMITING_FOLDER,
    currentFileTargets: tierMixedTargets,
    currentFileUnresolvedNames: tierMixedUnresolved,
    currentFileTargetOffsets: tierMixedTargetOffsets,
    currentFileUnresolvedNameOffsets: tierMixedUnresolvedOffsets,
    targetToSourceFolders: tierMixedFolders,
    unresolvedNameToSourceFolders: new Map(),
  };
  const tierMixedIndexedWords = {
    currentFile: {},
    currentVault: {},
    customDictionary: {},
    internalLink: { c: tierMixedWords },
    frontMatter: {},
  };
  const tierMixedOption = {
    folderPriority: {
      enabled: true,
      currentFilePath: CURRENT_FILE_PATH,
      limitingFolder: LIMITING_FOLDER,
      rankData: tierMixedRankData,
      folderRankCache: {
        getList: () => ({
          folder: "Novel/A",
          builtForLimitingFolder: LIMITING_FOLDER,
          globalVersion: 1,
          resolvedScores: tierMixedResolvedScores,
          unresolvedScores: new Map([
            ["ghost char", { level: 0, frequency: 2, score: 2, rank: 0 }],
          ]),
        }),
      },
    },
  };
  out.push({
    name: `suggest-keystroke char (fp on, tier-mixed ${TIER_MIXED_N})`,
    run: () => {
      const t = performance.now();
      suggestWords(
        tierMixedIndexedWords as any,
        "char",
        5,
        tierMixedOption as any,
      );
      return {
        ms: performance.now() - t,
        candidates: TIER_MIXED_N,
        pool: TIER_MIXED_N,
      };
    },
  });

  return out;
}
