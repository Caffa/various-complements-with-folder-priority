import { describe, expect, it, jest } from "@jest/globals";
import {
  ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS,
  createActiveFileRankFreshness,
} from "./active-file-rank-freshness";

// Fake mirroring Obsidian's debounce contract: with resetTimer=false a burst
// fires ONCE, `timeout` after the FIRST call; cancel drops a pending fire.
function fakeDebounce(cb: () => void, timeout = 0, resetTimer = false) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const fn = (() => {
    if (timer !== null) {
      if (!resetTimer) {
        return fn;
      }
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      cb();
    }, timeout);
    return fn;
  }) as unknown as { (): unknown; cancel: () => unknown };
  fn.cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return fn;
  };
  return fn;
}

function createDeps(
  overrides: Partial<Parameters<typeof createActiveFileRankFreshness>[0]> = {},
) {
  const calls = {
    restamp: jest.fn(),
    markFilePartDirty: jest.fn(),
  };
  const state = {
    activePath: "Notes/A.md" as string | null,
    enabled: true,
    unloaded: false,
  };
  const deps = {
    debounceFn: fakeDebounce,
    isActivePath: (path: string | null) =>
      path !== null && path === state.activePath,
    isEnabled: () => state.enabled,
    restamp: calls.restamp,
    markFilePartDirty: calls.markFilePartDirty,
    isUnloaded: () => state.unloaded,
    ...overrides,
  };
  return { controller: createActiveFileRankFreshness(deps), calls, state };
}

describe("active file rank freshness", () => {
  it("restamps and flags the index dirty by t+300 after an event", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls } = createDeps();

      controller.schedule("Notes/A.md");
      expect(calls.restamp).not.toHaveBeenCalled();

      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS - 1);
      expect(calls.restamp).not.toHaveBeenCalled();

      jest.advanceTimersByTime(1);
      expect(calls.restamp).toHaveBeenCalledTimes(1);
      expect(calls.markFilePartDirty).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not run when the folder priority gate is disabled", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls, state } = createDeps();
      state.enabled = false;

      controller.schedule("Notes/A.md");
      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS * 2);

      expect(calls.restamp).not.toHaveBeenCalled();
      expect(calls.markFilePartDirty).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("re-reads the gate at fire time: disabling after schedule prevents the fire", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls, state } = createDeps();

      controller.schedule("Notes/A.md");
      state.enabled = false;
      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS);
      expect(calls.restamp).not.toHaveBeenCalled();
      expect(calls.markFilePartDirty).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("ignores events for files that are not the active one", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls } = createDeps();

      controller.schedule("Other/B.md");
      controller.schedule(null);
      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS * 2);

      expect(calls.restamp).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("coalesces two events 100ms apart into one fire (non-resetting debounce)", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls } = createDeps();

      controller.schedule("Notes/A.md");
      jest.advanceTimersByTime(100);
      controller.schedule("Notes/A.md");
      jest.advanceTimersByTime(200);

      expect(calls.restamp).toHaveBeenCalledTimes(1);
      expect(calls.markFilePartDirty).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("cancel() prevents a pending fire", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls } = createDeps();

      controller.schedule("Notes/A.md");
      controller.cancel();
      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS * 2);

      expect(calls.restamp).not.toHaveBeenCalled();
      expect(calls.markFilePartDirty).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("a fire after unload is a no-op", () => {
    jest.useFakeTimers();
    try {
      const { controller, calls, state } = createDeps();

      controller.schedule("Notes/A.md");
      state.unloaded = true;
      jest.advanceTimersByTime(ACTIVE_FILE_RANK_FRESHNESS_DELAY_MS);

      expect(calls.restamp).not.toHaveBeenCalled();
      expect(calls.markFilePartDirty).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
