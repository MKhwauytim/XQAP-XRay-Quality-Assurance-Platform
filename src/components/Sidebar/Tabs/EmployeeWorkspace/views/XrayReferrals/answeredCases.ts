import type { ItemAnswer } from "../../../../../../data/answers/answerTypes";

/**
 * The ids, among `xrayImageIds`, that their current assignee has already
 * submitted an answer for, as this view sees them. That includes answers
 * still in this browser's outbox, which the approval desk's own answered check
 * cannot see. A transfer or replacement approved on such a case leaves the
 * answer filed under the old owner, so the work reads as not inspected
 * everywhere (field report 2026-12-01).
 *
 * `isOnHold` marks a «لا يوجد صورة» (معلّقة) submission. That is not finished
 * work — transferring or replacing it is the normal way out — so it does not
 * count; the approval reopens it before the case moves (`checkAnsweredCases`).
 */
export function submittedCaseIds(
  xrayImageIds: readonly string[],
  assigneeOf: (xrayImageId: string) => string | undefined,
  answersMap: ReadonlyMap<string, ItemAnswer>,
  isOnHold: (answer: ItemAnswer) => boolean = () => false
): string[] {
  return xrayImageIds.filter((id) => {
    const assignee = assigneeOf(id);
    if (assignee === undefined) return false;
    const answer = answersMap.get(`${id}::${assignee}`);
    return answer?.status === "submitted" && !isOnHold(answer);
  });
}
