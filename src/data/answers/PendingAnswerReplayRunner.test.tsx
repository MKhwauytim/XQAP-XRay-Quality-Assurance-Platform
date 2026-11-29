/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const replay = vi.hoisted(() => vi.fn(async () => ({ replayed: 0, alreadyOnDisk: 0, failed: 0, cannotLand: 0 })));
const prune = vi.hoisted(() => vi.fn());
const canMutate = vi.hoisted(() => vi.fn((_featureId: string) => true));
const isReadOnlyMode = vi.hoisted(() => vi.fn(() => false));

const adoptStray = vi.hoisted(() => vi.fn(async (_root: unknown, _options: { onlyUser?: string }) => ({ adopted: 0 })));

vi.mock("./pendingAnswerReplay", () => ({ replayPendingAnswers: replay }));
vi.mock("./strayFlatAnswers", () => ({ adoptStrayFlatAnswersAllMonths: adoptStray }));
vi.mock("./answerDraftStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./answerDraftStore")>()),
  pruneAnswerDrafts: prune,
}));
// A STABLE directoryHandle object -- unlike the real WorkspaceProvider
// context value, an inline object literal returned fresh on every mock call
// would itself change identity on every render, masking the exact
// canMutate-identity-churn bug the fix-round-2 tests below target.
const stableDirectoryHandle = vi.hoisted(() => ({ kind: "directory", name: "root" }));
vi.mock("../workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: stableDirectoryHandle, status: "ready" }),
}));
// The real `usePermissions()` hands back a BRAND NEW `canMutate` closure on
// every call (it is not memoized) -- wrapping the shared spy in a fresh arrow
// function here, rather than returning the spy itself, reproduces that
// identity churn so the fix-round-2 "no needless effect teardown" tests
// below actually exercise the bug they cover.
vi.mock("../../auth/usePermissions", () => ({
  usePermissions: () => ({ canMutate: (featureId: string) => canMutate(featureId) }),
}));
vi.mock("../storage/readOnlyMode", () => ({ isReadOnlyMode }));
// The runner's cadence is the app sync interval; a controllable stand-in
// (value + subscribers) so the tests can change it mid-flight.
const syncInterval = vi.hoisted(() => ({
  value: 30_000,
  listeners: new Set<(ms: number) => void>(),
}));
vi.mock("../workspace/workspaceSync", () => ({
  getSyncIntervalMs: () => syncInterval.value,
  subscribeToSyncInterval: (listener: (ms: number) => void) => {
    syncInterval.listeners.add(listener);
    return () => {
      syncInterval.listeners.delete(listener);
    };
  },
}));

// The unload guard follows the unsent count; a controllable stand-in so the
// test does not need IndexedDB.
const unsentCount = vi.hoisted(() => ({ value: 0 }));
vi.mock("./usePendingAnswerCount", () => ({ usePendingAnswerCount: () => unsentCount.value }));

import { PendingAnswerReplayRunner } from "./PendingAnswerReplayRunner";
import { RUNNING_APP_VERSION, setAppVersionGate } from "../storage/appVersionGate";

const PENDING_REPLAY_INTERVAL_MS = 30_000;

beforeEach(() => {
  syncInterval.value = PENDING_REPLAY_INTERVAL_MS;
  syncInterval.listeners.clear();
  unsentCount.value = 0;
  vi.useFakeTimers();
  replay.mockClear();
  adoptStray.mockClear();
  prune.mockClear();
  canMutate.mockReset().mockReturnValue(true);
  isReadOnlyMode.mockReset().mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setAppVersionGate({ minVersion: null, exempt: false });
});

describe("PendingAnswerReplayRunner", () => {
  it("prunes old drafts once, replays at mount, and again every interval", async () => {
    render(<PendingAnswerReplayRunner username="emp1" />);
    expect(prune).toHaveBeenCalledTimes(1);
    expect(replay).toHaveBeenCalledTimes(1);
    expect(replay).toHaveBeenCalledWith(expect.anything(), "emp1");
    expect(canMutate).toHaveBeenCalledWith("submit-answers");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).toHaveBeenCalledTimes(2);
  });

  it("does not replay when disabled", () => {
    render(<PendingAnswerReplayRunner username="emp1" enabled={false} />);
    expect(replay).not.toHaveBeenCalled();
  });

  // IMPORTANT 4 (fix round 1): a background poller must never write on the
  // signed-in user's behalf while the app is in demo/read-only mode.
  it("does not replay while the app is in read-only mode", async () => {
    isReadOnlyMode.mockReturnValue(true);
    render(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).not.toHaveBeenCalled();
  });

  it("does not replay from a copy older than the workspace minimum app version", async () => {
    setAppVersionGate({
      minVersion: `${Number(RUNNING_APP_VERSION.split(".")[0]) + 1}.0.0`,
      exempt: false,
    });
    render(<PendingAnswerReplayRunner username="emp1" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).not.toHaveBeenCalled();
  });

  // IMPORTANT 4 (fix round 1): a background poller must never write an
  // answer the signed-in role/permission state would not itself be allowed
  // to save -- gated on the SAME feature id the answer-save UI itself uses.
  it("does not replay without the submit-answers mutation capability", async () => {
    canMutate.mockReturnValue(false);
    render(<PendingAnswerReplayRunner username="emp1" />);
    expect(canMutate).toHaveBeenCalledWith("submit-answers");
    expect(replay).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).not.toHaveBeenCalled();
  });

  // Fix round 2 (minor): `canMutate`'s function IDENTITY changes on every
  // render of the real `usePermissions()` hook -- using it directly as an
  // effect dependency tore the interval down and fired an immediate extra
  // tick on every unrelated re-render. The effect must depend on the
  // DERIVED BOOLEAN instead, which only changes value when the underlying
  // permission state actually does.
  it("does not tear down and re-tick just because canMutate's identity changed across an unrelated re-render", async () => {
    const { rerender } = render(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).toHaveBeenCalledTimes(1);

    // Re-render with the same props and the same permission VALUE -- the
    // mock still hands back a brand-new canMutate closure, exactly like the
    // real hook would on any unrelated re-render of this component.
    rerender(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).toHaveBeenCalledTimes(1); // no extra synchronous tick from a needless teardown

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).toHaveBeenCalledTimes(2); // exactly one interval firing, not a duplicated one
  });

  // Fix round 2 (minor): the interval must install itself once the gate
  // flips from false to true (e.g. permissions finish loading after mount),
  // not only when it started out true.
  it("starts replaying once the mutation capability flips from false to true", async () => {
    canMutate.mockReturnValue(false);
    const { rerender } = render(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).not.toHaveBeenCalled();

    canMutate.mockReturnValue(true);
    rerender(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PENDING_REPLAY_INTERVAL_MS);
    });
    expect(replay).toHaveBeenCalledTimes(2);
  });

  it("follows getSyncIntervalMs() at start and restarts when the interval changes", async () => {
    syncInterval.value = 10_000;
    render(<PendingAnswerReplayRunner username="emp1" />);
    expect(replay).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(replay).toHaveBeenCalledTimes(2);

    act(() => {
      syncInterval.value = 60_000;
      for (const listener of [...syncInterval.listeners]) listener(60_000);
    });
    replay.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(replay).not.toHaveBeenCalled(); // the old 10 s cadence is gone
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(replay).toHaveBeenCalledTimes(1);
  });

  it("replays immediately when the browser comes back online", async () => {
    render(<PendingAnswerReplayRunner username="emp1" />);
    replay.mockClear();
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(replay).toHaveBeenCalledTimes(1);
  });

  it("replays when the tab becomes visible, and ignores the hidden state", () => {
    render(<PendingAnswerReplayRunner username="emp1" />);
    replay.mockClear();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(replay).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(replay).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });

  it("installs the beforeunload guard only while answers are unsent", () => {
    const probe = (): boolean => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const { rerender } = render(<PendingAnswerReplayRunner username="emp1" />);
    expect(probe()).toBe(false);

    unsentCount.value = 2;
    rerender(<PendingAnswerReplayRunner username="emp1" />);
    expect(probe()).toBe(true);

    unsentCount.value = 0;
    rerender(<PendingAnswerReplayRunner username="emp1" />);
    expect(probe()).toBe(false);
  });

  it("removes its listeners and subscription on unmount", () => {
    const { unmount } = render(<PendingAnswerReplayRunner username="emp1" />);
    expect(syncInterval.listeners.size).toBe(1);
    unmount();
    expect(syncInterval.listeners.size).toBe(0);
    replay.mockClear();
    window.dispatchEvent(new Event("online"));
    expect(replay).not.toHaveBeenCalled();
  });

  describe("stray answers from outdated app copies", () => {
    it("scans every employee's strays at mount and every 5 minutes for an answer-on-behalf holder", async () => {
      render(<PendingAnswerReplayRunner username="admin" />);
      expect(adoptStray).toHaveBeenCalledTimes(1);
      expect(adoptStray).toHaveBeenCalledWith(stableDirectoryHandle, {});
      await act(async () => { vi.advanceTimersByTime(5 * 60_000); });
      expect(adoptStray).toHaveBeenCalledTimes(2);
    });

    it("limits an ordinary employee to their own strays", () => {
      canMutate.mockImplementation((featureId: string) => featureId !== "answer-on-behalf");
      render(<PendingAnswerReplayRunner username="emp1" />);
      expect(adoptStray).toHaveBeenCalledWith(stableDirectoryHandle, { onlyUser: "emp1" });
    });

    it("never scans without permission to submit answers, or in read-only mode", () => {
      canMutate.mockReturnValue(false);
      render(<PendingAnswerReplayRunner username="emp1" />);
      cleanup();
      canMutate.mockReturnValue(true);
      isReadOnlyMode.mockReturnValue(true);
      render(<PendingAnswerReplayRunner username="emp1" />);
      expect(adoptStray).not.toHaveBeenCalled();
    });
  });
});
