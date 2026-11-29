import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { loadEmployeeAnswers } from "./answerStorage";

export type AnsweredCheck =
  | { kind: "clear" }
  | { kind: "answered"; xrayImageIds: string[] }
  | { kind: "unverifiable" };

/**
 * Which of `xrayImageIds` already carry a submitted answer from `username`.
 *
 * Moving or retiring such a case leaves the answer filed under its author while
 * the case belongs to someone else, so finished work reads as not inspected
 * everywhere (field report 2026-11-29). A read that fails, or that could not
 * open one of the employee's segments, cannot prove "unanswered", so it is
 * reported as `unverifiable` and callers refuse rather than guess.
 */
export async function checkAnsweredCases(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageIds: readonly string[]
): Promise<AnsweredCheck> {
  let file;
  try {
    file = await loadEmployeeAnswers(directoryHandle, monthFolderName, username);
  } catch {
    return { kind: "unverifiable" };
  }
  if (file.unreadableSegments?.length) return { kind: "unverifiable" };
  const wanted = new Set(xrayImageIds);
  const answered = file.items
    .filter((item) => item.status === "submitted" && wanted.has(item.xrayImageId))
    .map((item) => item.xrayImageId)
    .sort();
  return answered.length > 0 ? { kind: "answered", xrayImageIds: answered } : { kind: "clear" };
}
