/**
 * Repair link-rank stamps when an annotate pass ends or is superseded.
 *
 * An annotate pass stamps the active file's words from rankData captured at
 * its start. By the time the pass completes (done) or is abandoned (a newer
 * pass bumped the generation), a freshness restamp may have run and the file's
 * links may have changed: the captured slices can leave stale tier-1 stamps
 * on keys the live snapshot no longer has — stamps nothing later repairs,
 * because computeLinkRank trusts a word's own stamps once `_rankPrecomputed`
 * is set.
 *
 * The repair re-stamps the captured path with force (re-aligning every key
 * the live snapshot has), demotes the captured keys the fresh snapshot lost,
 * and re-applies the live active file's stamps so a same-switch interleaving
 * cannot leave its keys holding the captured file's offsets.
 */

import type { InternalLinkWordProvider } from "../provider/InternalLinkWordProvider";

export type AnnotationStampRepairDeps = {
  provider: Pick<
    InternalLinkWordProvider,
    "restampCurrentFileRank" | "demoteStaleStampKeys"
  >;
  /** Re-apply the live active file's stamps (AutoCompleteSuggest#restampCurrentFileRankForActiveFile). */
  restampActive: () => void;
  isUnloaded: () => boolean;
  isEnabled: () => boolean;
};

/** The current-file rank maps an annotate pass captured from its rankData. */
export type AnnotationRankSnapshot = {
  currentFileTargets?: ReadonlyMap<string, number>;
  currentFileTargetOffsets?: ReadonlyMap<string, number>;
  currentFileUnresolvedNames?: ReadonlyMap<string, number>;
  currentFileUnresolvedNameOffsets?: ReadonlyMap<string, number>;
};

/** Keys of `map` that `isLive` reports as absent from the fresh snapshot. */
function missingKeys<T>(
  map: ReadonlyMap<string, T> | undefined,
  isLive: (key: string) => boolean,
): Set<string> {
  const stale = new Set<string>();
  for (const key of map?.keys() ?? []) {
    if (!isLive(key)) {
      stale.add(key);
    }
  }
  return stale;
}

export function repairAnnotationStamps(
  deps: AnnotationStampRepairDeps,
  capturedActivePath: string | null | undefined,
  capturedRankData: AnnotationRankSnapshot | undefined,
): void {
  if (deps.isUnloaded()) return;
  if (!deps.isEnabled()) return;
  if (!capturedActivePath || !capturedRankData) return;
  const snap = deps.provider.restampCurrentFileRank(capturedActivePath, true);
  if (!snap) return;
  const isLiveTarget = (key: string) =>
    snap.targets.has(key) || snap.targetOffsets.has(key);
  const isLiveName = (key: string) =>
    snap.unresolvedNames.has(key) || snap.unresolvedNameOffsets.has(key);
  const staleTargets = new Set([
    ...missingKeys(capturedRankData.currentFileTargets, isLiveTarget),
    ...missingKeys(capturedRankData.currentFileTargetOffsets, isLiveTarget),
  ]);
  const staleNames = new Set([
    ...missingKeys(capturedRankData.currentFileUnresolvedNames, isLiveName),
    ...missingKeys(
      capturedRankData.currentFileUnresolvedNameOffsets,
      isLiveName,
    ),
  ]);
  if (staleTargets.size > 0 || staleNames.size > 0) {
    deps.provider.demoteStaleStampKeys(staleTargets, staleNames);
  }
  // The captured-path repair re-stamps that file; re-apply the live active
  // file's stamps so a same-switch interleaving cannot leave its keys with
  // the captured file's offsets (idempotent when no switch happened).
  deps.restampActive();
}
