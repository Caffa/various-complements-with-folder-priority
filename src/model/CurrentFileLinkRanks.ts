/**
 * Snapshot of the current file's outgoing-link ranks.
 *
 * Frequency maps mirror metadataCache.resolvedLinks / unresolvedLinks for one
 * source file (unresolved keys are lowercased). Offset maps carry the MAX
 * `position.start.offset` of each link occurrence in that file, extracted from
 * the file cache. A link counts toward `targetOffsets` when
 * `getFirstLinkpathDest` resolves it, and toward `unresolvedNameOffsets`
 * (by lowercased link text) when it does not.
 */
export type CurrentFileLinkRanks = {
  targets: Map<string, number>;
  unresolvedNames: Map<string, number>;
  targetOffsets: Map<string, number>;
  unresolvedNameOffsets: Map<string, number>;
};

type LinkCacheLike = {
  link?: string;
  position?: { start?: { offset?: number } };
};

type FileCacheLike = { links?: readonly LinkCacheLike[] };

export type CurrentFileLinkRanksAppLike = {
  vault?: { getAbstractFileByPath?: (path: string) => unknown };
  metadataCache?: {
    resolvedLinks?: Record<string, Record<string, number>>;
    unresolvedLinks?: Record<string, Record<string, number>>;
    // Method syntax keeps parameter checks bivariant so the real App type
    // (getFileCache(file: TFile)) stays assignable to this loose shape.
    getFileCache?(file: unknown): FileCacheLike | null | undefined;
    getFirstLinkpathDest?(
      linkpath: string,
      sourcePath: string,
    ): { path?: string } | null | undefined;
  };
};

export function emptyCurrentFileLinkRanks(): CurrentFileLinkRanks {
  return {
    targets: new Map(),
    unresolvedNames: new Map(),
    targetOffsets: new Map(),
    unresolvedNameOffsets: new Map(),
  };
}

function recordOffset(
  offsets: Map<string, number>,
  key: string,
  offset: number,
): void {
  const current = offsets.get(key);
  if (current === undefined || offset > current) {
    offsets.set(key, offset);
  }
}

/**
 * Merge resolvedLinks/unresolvedLinks counts for `activePath` with per-link
 * positions from the file cache. Every Obsidian API access is optional-chained
 * so a minimal 2-field App mock (resolvedLinks + unresolvedLinks only) still
 * yields valid (empty) offset maps.
 */
export function extractCurrentFileLinkRanks(
  appLike: CurrentFileLinkRanksAppLike,
  activePath: string | null,
): CurrentFileLinkRanks {
  const result = emptyCurrentFileLinkRanks();
  if (activePath === null) {
    return result;
  }

  const resolvedLinks = appLike.metadataCache?.resolvedLinks;
  if (resolvedLinks !== undefined) {
    const targets = resolvedLinks[activePath];
    if (targets !== undefined) {
      for (const [target, count] of Object.entries(targets)) {
        result.targets.set(target, count);
      }
    }
  }

  const unresolvedLinks = appLike.metadataCache?.unresolvedLinks;
  if (unresolvedLinks !== undefined) {
    const unresolved = unresolvedLinks[activePath];
    if (unresolved !== undefined) {
      for (const [name, count] of Object.entries(unresolved)) {
        result.unresolvedNames.set(name.toLowerCase(), count);
      }
    }
  }

  const file = appLike.vault?.getAbstractFileByPath?.(activePath);
  if (file === undefined || file === null) {
    return result;
  }
  const links = appLike.metadataCache?.getFileCache?.(file)?.links;
  if (links === undefined) {
    return result;
  }

  for (const lc of links) {
    const offset = lc.position?.start?.offset;
    if (offset === undefined || lc.link === undefined) {
      continue;
    }
    const dest = appLike.metadataCache?.getFirstLinkpathDest?.(
      lc.link,
      activePath,
    );
    if (dest?.path !== undefined && dest !== null) {
      recordOffset(result.targetOffsets, dest.path, offset);
    } else {
      recordOffset(result.unresolvedNameOffsets, lc.link.toLowerCase(), offset);
    }
  }

  return result;
}

export type RankStampDelta = {
  changedTargetPaths: Set<string>;
  changedUnresolvedNames: Set<string>;
};

/**
 * Symmetric difference between two snapshots, including offset-only changes:
 * a key is "changed" when it is present in only one snapshot, or present in
 * both with a different MAX offset. Counts are ignored (they do not feed the
 * rank stamps).
 */
export function computeRankStampDeltas(
  prev: CurrentFileLinkRanks | undefined,
  next: CurrentFileLinkRanks,
): RankStampDelta {
  const changedTargetPaths = new Set<string>();
  const changedUnresolvedNames = new Set<string>();
  if (prev === undefined) {
    for (const key of next.targets.keys()) {
      changedTargetPaths.add(key);
    }
    for (const key of next.targetOffsets.keys()) {
      changedTargetPaths.add(key);
    }
    for (const key of next.unresolvedNames.keys()) {
      changedUnresolvedNames.add(key);
    }
    for (const key of next.unresolvedNameOffsets.keys()) {
      changedUnresolvedNames.add(key);
    }
    return { changedTargetPaths, changedUnresolvedNames };
  }

  for (const key of prev.targets.keys()) {
    if (!next.targets.has(key)) {
      changedTargetPaths.add(key);
    }
  }
  for (const key of next.targets.keys()) {
    if (!prev.targets.has(key)) {
      changedTargetPaths.add(key);
    }
  }
  for (const key of prev.targetOffsets.keys()) {
    if (prev.targetOffsets.get(key) !== next.targetOffsets.get(key)) {
      changedTargetPaths.add(key);
    }
  }
  for (const key of next.targetOffsets.keys()) {
    if (!prev.targetOffsets.has(key)) {
      changedTargetPaths.add(key);
    }
  }

  for (const key of prev.unresolvedNames.keys()) {
    if (!next.unresolvedNames.has(key)) {
      changedUnresolvedNames.add(key);
    }
  }
  for (const key of next.unresolvedNames.keys()) {
    if (!prev.unresolvedNames.has(key)) {
      changedUnresolvedNames.add(key);
    }
  }
  for (const key of prev.unresolvedNameOffsets.keys()) {
    if (
      prev.unresolvedNameOffsets.get(key) !==
      next.unresolvedNameOffsets.get(key)
    ) {
      changedUnresolvedNames.add(key);
    }
  }
  for (const key of next.unresolvedNameOffsets.keys()) {
    if (!prev.unresolvedNameOffsets.has(key)) {
      changedUnresolvedNames.add(key);
    }
  }

  return { changedTargetPaths, changedUnresolvedNames };
}
