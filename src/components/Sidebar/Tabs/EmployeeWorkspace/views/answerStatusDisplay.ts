// The one label/badge mapping for `displayAnswerState`, shared by the queue
// badge, the preview strip, the results page and the status filter so the four
// can never disagree about what a case is.
import type { AnswerDisplayState } from "../../../../../data/tracking/deadlineTracking";
import type { Labels } from "../../../../../data/labels/useLabels";

export function answerStatusLabel(state: AnswerDisplayState, labels: Labels): string {
  switch (state) {
    case "completed": return labels.status_completed;
    case "hold": return labels.status_on_hold;
    case "replaced": return labels.status_replaced;
    case "reopened": return labels.status_reopened;
    case "draft": return labels.status_draft;
    case "pending": return labels.status_pending;
  }
}

export const ANSWER_STATUS_BADGE_CLASS: Record<Exclude<AnswerDisplayState, "replaced">, string> = {
  completed: "ew-badge-done",
  hold: "ew-badge-onhold",
  reopened: "ew-badge-reopened",
  draft: "ew-badge-draft",
  pending: "ew-badge-pending",
};

/** The status filter's option value for each display state. */
export const ANSWER_STATUS_FILTER_VALUE: Record<AnswerDisplayState, string> = {
  completed: "submitted",
  hold: "on_hold",
  replaced: "replaced",
  reopened: "reopened",
  draft: "draft",
  pending: "pending",
};
