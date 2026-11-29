import type { MutationCapability } from "../../../../../../auth/mutationCapability";
import { getLabels } from "../../../../../../data/labels/labelsStore";

/**
 * The message for an approval action the current role may not perform, naming
 * the actual cause so the person (or their admin) knows what to change.
 */
export function approvalDeniedMessage(action: string, capability: MutationCapability): string {
  const L = getLabels();
  const head = L.msg_approval_denied.replace("{action}", action);
  switch (capability.reason) {
    case "page-not-editable":
      return `${head} ${L.msg_approval_denied_page}`;
    case "feature-disabled":
      return `${head} ${L.msg_approval_denied_feature}`;
    case "read-only-mode":
      return `${head} ${L.msg_approval_denied_read_only}`;
    case "workspace-unavailable":
      return `${head} ${L.msg_approval_denied_workspace}`;
    default:
      return head;
  }
}
