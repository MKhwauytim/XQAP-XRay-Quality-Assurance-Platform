import { useEffect, useState } from "react";
import type { UserPriority } from "../auth/authTypes";
import { readUserManagementState, subscribeToUserManagementChanges } from "../auth/userManagement";
import type { DirectoryHandleLike } from "../data/storage/fileSystemAccess";
import { logError } from "../data/storage/errorLogger";
import { subscribeToDataRefresh } from "../data/workspace/dataRefreshSignal";
import { isPriorityExempt, isPriorityHeld, type PriorityProgress } from "../data/priorityLock/priorityLock";
import { loadPriorityProgress } from "../data/priorityLock/priorityLockLoader";

export type PriorityLockState =
  | { kind: "none" }
  /** Read in flight: held until it answers, so the full app never flashes up first. */
  | { kind: "checking"; priority: UserPriority }
  | { kind: "held"; priority: UserPriority; progress: PriorityProgress };

function currentPriority(username: string, role: string): UserPriority | null {
  if (isPriorityExempt(role)) return null;
  return readUserManagementState().users.find((user) => user.username === username)?.priority ?? null;
}

function holdKey(priority: UserPriority | null): string | null {
  // The duplicates review adds links the employee's session must pick up.
  return priority ? `${priority.importId}@${priority.setAt}@${priority.duplicatesCheckedAt ?? ""}` : null;
}

/**
 * Whether the signed-in account is held by «أولوية قصوى». Re-checks when the
 * roster changes (an admin set the account back to «نشط»), on every data
 * refresh — which includes the local broadcast every answer save sends.
 */
export function usePriorityLock(
  username: string,
  role: string,
  directoryHandle: DirectoryHandleLike | null,
  workspaceReady: boolean
): PriorityLockState {
  const [priority, setPriority] = useState<UserPriority | null>(() => currentPriority(username, role));
  const [progress, setProgress] = useState<{ key: string; value: PriorityProgress } | null>(null);
  const [recheck, setRecheck] = useState(0);

  useEffect(() => {
    // Keep the same object while the hold is the same, so consumers keyed on it
    // (the case queue's loader) do not reload on every unrelated roster change.
    const update = () => {
      const next = currentPriority(username, role);
      setPriority((previous) => (holdKey(previous) === holdKey(next) ? previous : next));
    };
    update();
    return subscribeToUserManagementChanges(update);
  }, [username, role]);

  useEffect(() => subscribeToDataRefresh(() => setRecheck((n) => n + 1)), []);

  // A re-set priority (new setAt, possibly new cases) is a different hold.
  const key = holdKey(priority);
  useEffect(() => {
    if (priority === null || key === null || !directoryHandle || !workspaceReady) return;
    let live = true;
    loadPriorityProgress(directoryHandle, username, priority, { reflect: true })
      .then((value) => { if (live) setProgress({ key, value }); })
      .catch((error: unknown) => logError("priorityLock:load", error));
    return () => { live = false; };
    // `priority` is read through `key`: a fresh object for the same hold must not re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, directoryHandle, workspaceReady, username, recheck]);

  if (priority === null) return { kind: "none" };
  if (progress === null || progress.key !== key) return { kind: "checking", priority };
  return isPriorityHeld(progress.value) ? { kind: "held", priority, progress: progress.value } : { kind: "none" };
}
