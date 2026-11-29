import type { MutationCapability } from "../../../../auth/mutationCapability";
import { getLabels } from "../../../../data/labels/labelsStore";

/**
 * Maps a rejected export MutationCapability to the message shown to the user.
 *
 * The distinction matters and used to be lost. The demo/viewer account is role
 * "admin" (full feature access, so `can` and the render-time `canExportReports`
 * gate both read true) but `session.mode === "demo"`, which
 * `getMutationCapability` rejects with reason "read-only-mode" — a completely
 * different cause from "feature-disabled"/"page-not-editable". Showing the
 * generic no-permission message there is actively misleading: the viewer *does*
 * have export permission, the session is just read-only. The same holds for a
 * copy older than the workspace's minimum app version ("outdated-app").
 *
 * Reads through `getLabels()` rather than `useLabels()` because this is a module
 * function called from event handlers, not a component — `getLabels()` still
 * picks up an admin's Settings-tab override, it simply does not re-render on it.
 */
export function exportBlockedMessage(reason: MutationCapability["reason"]): string {
  const L = getLabels();
  if (reason === "read-only-mode") return L.msg_export_read_only_demo;
  if (reason === "outdated-app") return L.msg_export_outdated_app;
  return L.msg_export_not_permitted;
}
