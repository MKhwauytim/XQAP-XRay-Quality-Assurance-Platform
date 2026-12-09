import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { UserPriority } from "../../auth/authTypes";
import { loadAdhocAnswerItems } from "../adhocImport/adhocImportEmployeeView";
import { loadPendingAnswerRecords } from "../answers/answerLocalMirror";
import { logError } from "../storage/errorLogger";
import { priorityProgress, type PriorityProgress } from "./priorityLock";
import { loadPriorityEntries } from "./priorityEntries";

/**
 * The employee's progress through the held file's cases. Answers still queued on
 * this device count: an outbox save is the employee's finished work, and making
 * them wait for the background flush would hold them on a case they answered.
 */
export async function loadPriorityProgress(
  directoryHandle: DirectoryHandleLike,
  username: string,
  priority: UserPriority
): Promise<PriorityProgress> {
  const entries = await loadPriorityEntries(directoryHandle, username, false, priority);
  const [shared, pending] = await Promise.all([
    loadAdhocAnswerItems(directoryHandle, entries),
    loadPendingAnswerRecords(username).catch((error: unknown) => {
      logError("priorityLock:loadPending", error);
      return [];
    }),
  ]);
  return priorityProgress(entries, [...shared, ...pending.map((record) => record.item)], username);
}
