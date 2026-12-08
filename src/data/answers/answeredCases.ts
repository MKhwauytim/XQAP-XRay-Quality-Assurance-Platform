import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { loadEmployeeAnswers } from "./answerStorage";
import type { ItemAnswer } from "./answerTypes";
import { isNoImageSubmission } from "./noImageAnswer";
import { loadInspectionTemplateSelection } from "../templates/templateSelectionStorage";
import { loadTemplateIncludingDeleted } from "../templates/templateStorage";
import { resolveAnswerTemplates, resolveTemplateForAnswer } from "../templates/templateAnswerResolution";

export type AnsweredCheck =
  | { kind: "clear"; onHoldIds: string[] }
  | { kind: "answered"; xrayImageIds: string[] }
  | { kind: "unverifiable" };

/** Ids among `submitted` whose answer is a «لا يوجد صورة» (معلّقة) submission. */
async function noImageIds(
  directoryHandle: DirectoryHandleLike,
  submitted: readonly ItemAnswer[]
): Promise<Set<string>> {
  const selection = await loadInspectionTemplateSelection(directoryHandle);
  const active = selection ? await loadTemplateIncludingDeleted(directoryHandle, selection.templateId) : null;
  const templatesById = await resolveAnswerTemplates(directoryHandle, active, submitted);
  return new Set(
    submitted
      .filter((item) => isNoImageSubmission(item, resolveTemplateForAnswer(item, templatesById, active)))
      .map((item) => item.xrayImageId)
  );
}

/**
 * Which of `xrayImageIds` already carry a submitted answer from `username`.
 *
 * Moving or retiring such a case leaves the answer filed under its author while
 * the case belongs to someone else, so finished work reads as not inspected
 * everywhere (field report 2026-11-29). A read that fails, or that could not
 * open one of the employee's segments, cannot prove "unanswered", so it is
 * reported as `unverifiable` and callers refuse rather than guess.
 *
 * With `allowOnHold`, a «لا يوجد صورة» submission does not count as answered:
 * it is not a finished inspection (see `isNoImageSubmission`), and a case stuck
 * that way is exactly what gets transferred or replaced. Such ids come back in
 * `onHoldIds`; the caller must reopen those answers before moving the case so
 * nothing stays filed as submitted under the old owner. An answer whose
 * template cannot be resolved is never treated as on hold.
 */
export async function checkAnsweredCases(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  username: string,
  xrayImageIds: readonly string[],
  options: { allowOnHold?: boolean } = {}
): Promise<AnsweredCheck> {
  let file;
  try {
    file = await loadEmployeeAnswers(directoryHandle, monthFolderName, username);
  } catch {
    return { kind: "unverifiable" };
  }
  if (file.unreadableSegments?.length) return { kind: "unverifiable" };
  const wanted = new Set(xrayImageIds);
  const submitted = file.items.filter((item) => item.status === "submitted" && wanted.has(item.xrayImageId));
  const onHold = options.allowOnHold && submitted.length > 0 ? await noImageIds(directoryHandle, submitted) : new Set<string>();
  const answered = submitted.map((item) => item.xrayImageId).filter((id) => !onHold.has(id)).sort();
  if (answered.length > 0) return { kind: "answered", xrayImageIds: answered };
  return { kind: "clear", onHoldIds: [...onHold].sort() };
}
