import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { UserPriority } from "../../auth/authTypes";
import { loadAdhocAnswerItems } from "../adhocImport/adhocImportEmployeeView";
import { loadPendingAnswerRecords } from "../answers/answerLocalMirror";
import { logError } from "../storage/errorLogger";
import { priorityProgress, type PriorityProgress } from "./priorityLock";
import { loadPriorityEntries } from "./priorityEntries";
import { reflectPriorityAnswers } from "./priorityDuplicateActions";
import { notifyLocalDataChange } from "../workspace/dataRefreshSignal";

/**
 * The employee's progress through the held file's cases. Answers still queued on
 * this device count: an outbox save is the employee's finished work, and making
 * them wait for the background flush would hold them on a case they answered.
 */
export async function loadPriorityProgress(
  directoryHandle: DirectoryHandleLike,
  username: string,
  priority: UserPriority,
  /** Only from the held employee's own session: writes into their answers. */
  options: { reflect?: boolean } = {}
): Promise<PriorityProgress> {
  const entries = await loadPriorityEntries(directoryHandle, username, false, priority);
  const [shared, pending] = await Promise.all([
    loadAdhocAnswerItems(directoryHandle, entries),
    loadPendingAnswerRecords(username).catch((error: unknown) => {
      logError("priorityLock:loadPending", error);
      return [];
    }),
  ]);
  if (options.reflect) {
    void reflectPriorityAnswers(directoryHandle, username, priority, entries, shared)
      .then((written) => { if (written > 0) notifyLocalDataChange(["answers"]); })
      .catch((error: unknown) => logError("priorityLock:reflect", error));
  }
  return priorityProgress(entries, [...shared, ...pending.map((record) => record.item)], username);
}
