import type { UserPriority } from "../../auth/authTypes";
import { readUserManagementState, writeUserManagementState } from "../../auth/userManagement";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { syncUserManagementToDisk } from "../workspace/userSync";
import { withPriority } from "./priorityLock";
import {
  applyPriorityDuplicates,
  type DuplicateResult,
  type DuplicateScan,
  type OnDuplicateProgress,
} from "./priorityDuplicateActions";

/**
 * Sets (or, with null, clears) «أولوية قصوى» on the named accounts and saves the
 * roster. Returns how many existing accounts it touched; a username with no
 * account is skipped.
 */
export async function applyPriorityToUsers(
  directoryHandle: DirectoryHandleLike,
  usernames: readonly string[],
  priority: UserPriority | null,
  actor: string
): Promise<number> {
  const state = readUserManagementState();
  const targets = new Set(usernames.filter((name) => state.users.some((user) => user.username === name)));
  if (targets.size === 0) return 0;
  const next = { ...state, users: withPriority(state.users, targets, priority, new Date().toISOString()) };
  // Disk first: a failed write must leave this admin's view matching what
  // every other machine sees, not show a hold (or a release) that never landed.
  await syncUserManagementToDisk(directoryHandle, next, actor);
  writeUserManagementState(next);
  return targets.size;
}

/**
 * Settles the held cases' copies elsewhere (after the admin saw the preview)
 * and saves the hold on `usernames` with the links, marked reviewed. With
 * `settle: false` it only marks the hold reviewed: nothing was found.
 */
export async function setPriorityReviewed(
  directoryHandle: DirectoryHandleLike,
  usernames: readonly string[],
  priority: UserPriority,
  actor: string,
  settle: boolean,
  options: { scan?: DuplicateScan; onProgress?: OnDuplicateProgress } = {}
): Promise<{ count: number; result: DuplicateResult | null }> {
  const result = settle ? await applyPriorityDuplicates(directoryHandle, priority, actor, options) : null;
  const { links: _old, ...rest } = priority;
  void _old;
  const links = result?.links ?? [];
  const next: UserPriority = {
    ...rest,
    ...(links.length > 0 ? { links } : {}),
    duplicatesCheckedAt: new Date().toISOString(),
    duplicatesResult: { copied: result?.copied ?? 0, pulled: result?.pulled ?? 0, skipped: result?.skipped ?? 0 },
  };
  return { count: await applyPriorityToUsers(directoryHandle, usernames, next, actor), result };
}
