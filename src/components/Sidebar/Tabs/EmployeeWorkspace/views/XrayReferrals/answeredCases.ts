import type { ItemAnswer } from "../../../../../../data/answers/answerTypes";

/**
 * The ids, among `xrayImageIds`, that their current assignee has already
 * submitted an answer for, as this view sees them. That includes answers
 * still in this browser's outbox, which the approval desk's own answered check
 * cannot see. A transfer or replacement approved on such a case leaves the
 * answer filed under the old owner, so the work reads as not inspected
 * everywhere (field report 2026-12-01).
 */
export function submittedCaseIds(
  xrayImageIds: readonly string[],
  assigneeOf: (xrayImageId: string) => string | undefined,
  answersMap: ReadonlyMap<string, ItemAnswer>
): string[] {
  return xrayImageIds.filter((id) => {
    const assignee = assigneeOf(id);
    return assignee !== undefined && answersMap.get(`${id}::${assignee}`)?.status === "submitted";
  });
}
