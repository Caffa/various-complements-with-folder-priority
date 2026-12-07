/**
 * Debounced freshness for the active file's current-file link rank stamps.
 *
 * While editing, the active file's outgoing links change continuously; this
 * controller coalesces those changes into ONE restamp ≤DELAY_MS after the
 * first event of a burst (non-resetting trailing debounce, injected so the
 * behavior is testable without Obsidian). Scheduling is O(1) per event: an
 * active-path check, an enabled check, and a debounced call.
 */

export type RankFreshnessDebouncer = (() => unknown) & {
  cancel(): unknown;
};

export type RankFreshnessDebounceFn = (
  cb: () => void,
  timeout?: number,
  resetTimer?: boolean,
) => RankFreshnessDebouncer;

export type ActiveFileRankFreshnessDeps = {
  /** Obsidian's `debounce` in production; a fake with the same contract in tests. */
  debounceFn: RankFreshnessDebounceFn;
  /** Whether the event path belongs to the currently active file. */
  isActivePath: (path: string | null) => boolean;
  /** Live read of the folder-priority setting (re-checked at fire time). */
  isEnabled: () => boolean;
  /** Restamp the active file's link rank stamps. */
  restamp: () => void;
  /** Flag the rank index's file part for a lazy rebuild. */
  markFilePartDirty: () => void;
  /** True once the plugin is unloading; scheduled fires become no-ops. */
  isUnloaded: () => boolean;
};

export const ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS = 300;

export function createActiveFileRankFreshness(
  deps: ActiveFileRankFreshnessDeps,
): {
  /** O(1) per event; no-op when disabled, inactive, or already pending. */
  schedule: (path: string | null) => void;
  /** Drop any pending fire (called on plugin unload). */
  cancel: () => void;
} {
  const fire = () => {
    if (deps.isUnloaded()) {
      return;
    }
    // Settings are re-read at fire time: the enabled state may have flipped
    // between scheduling and firing.
    if (!deps.isEnabled()) {
      return;
    }
    deps.restamp();
    if (deps.isUnloaded()) {
      return;
    }
    deps.markFilePartDirty();
  };

  // resetTimer=false: a burst of edits fires ONCE, ≤DELAY_MS after the first
  // event — matches Obsidian's non-resetting debounce contract.
  const debouncedFire = deps.debounceFn(
    fire,
    ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS,
    false,
  );

  return {
    schedule(path: string | null) {
      if (deps.isUnloaded()) {
        return;
      }
      if (path === null || !deps.isActivePath(path)) {
        return;
      }
      if (!deps.isEnabled()) {
        return;
      }
      debouncedFire();
    },
    cancel() {
      debouncedFire.cancel();
    },
  };
}
