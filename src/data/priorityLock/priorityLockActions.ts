import type { UserPriority } from "../../auth/authTypes";
import { readUserManagementState, writeUserManagementState } from "../../auth/userManagement";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { syncUserManagementToDisk } from "../workspace/userSync";
import { withPriority } from "./priorityLock";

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
