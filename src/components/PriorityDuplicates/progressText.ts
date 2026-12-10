import type { Labels } from "../../data/labels/labelsStore";
import type { DuplicateProgress } from "../../data/priorityLock/priorityDuplicateActions";

/** What a running duplicates scan or apply is doing, for the admin watching it. */
export function progressText(L: Labels, progress: DuplicateProgress | null): string {
  if (!progress) return L.priority_duplicates_checking;
  const template = progress.phase === "read" ? L.priority_duplicates_progress_read : L.priority_duplicates_progress_write;
  return template.replace("{done}", String(progress.done)).replace("{total}", String(progress.total));
}
