import type { UserPriority } from "../../auth/authTypes";
import { loadAdhocEntriesForImports, type AdhocDistributionEntry } from "../adhocImport/adhocImportEmployeeView";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { entriesInPriorityScope, priorityImportIds } from "./priorityLock";

/** The held file's entries, read from every import store its cases live in. */
export async function loadPriorityEntries(
  directoryHandle: DirectoryHandleLike,
  username: string,
  canSeeAll: boolean,
  priority: UserPriority
): Promise<AdhocDistributionEntry[]> {
  const entries = await loadAdhocEntriesForImports(directoryHandle, username, canSeeAll, priorityImportIds(priority));
  return entriesInPriorityScope(entries, priority);
}
