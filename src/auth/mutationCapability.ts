import type { AuthRole } from "./authTypes";
import {
  FEATURE_MUTATION_STORAGE_LOOKUP,
  FEATURE_TAB_LOOKUP,
  hasFeature,
  hasRolePermission,
  isTabRestrictedForRole,
  type FeaturePermission,
  type RolePermission,
} from "./userManagement";

export type MutationDenialReason =
  | "unknown-feature"
  | "page-not-editable"
  | "feature-disabled"
  | "read-only-mode"
  | "workspace-unavailable"
  | "outdated-app";

export type MutationCapability =
  | { allowed: true; reason: null }
  | { allowed: false; reason: MutationDenialReason };

type MutationCapabilityInput = {
  role: AuthRole;
  featureId: string;
  permissions: RolePermission[];
  featurePermissions: FeaturePermission[];
  isReadOnly: boolean;
  workspaceReady: boolean;
  /**
   * This copy is older than the workspace's minimum app version and the
   * session is not exempt (`appVersionGate.isAppWriteBlocked`). Defaults to false.
   */
  isAppOutdated?: boolean;
};

/**
 * Central authorization decision for commands that change application or
 * workspace state. Visibility checks use `can`; mutations must use this helper.
 */
export function getMutationCapability({
  role,
  featureId,
  permissions,
  featurePermissions,
  isReadOnly,
  workspaceReady,
  isAppOutdated = false,
}: MutationCapabilityInput): MutationCapability {
  const tabId = FEATURE_TAB_LOOKUP[featureId];
  if (!tabId) return { allowed: false, reason: "unknown-feature" };

  // The code ceiling caps what the matrix can grant (canAccessTab enforces the same
  // rule for navigation). Without this, a permission row that is outside the ceiling
  // -- impossible to create in the UI, but reachable via a hand-edited
  // users.permissions.json or a file written before a ceiling narrowed -- would still
  // authorize mutations on a page the role can never actually open.
  if (isTabRestrictedForRole(role, tabId)) {
    return { allowed: false, reason: "page-not-editable" };
  }

  if (!hasRolePermission(permissions, role, tabId, "edit")) {
    return { allowed: false, reason: "page-not-editable" };
  }

  if (!hasFeature(featurePermissions, role, featureId)) {
    return { allowed: false, reason: "feature-disabled" };
  }

  if (isReadOnly) return { allowed: false, reason: "read-only-mode" };

  const writesWorkspace = FEATURE_MUTATION_STORAGE_LOOKUP[featureId] === "workspace";

  if (writesWorkspace && !workspaceReady) {
    return { allowed: false, reason: "workspace-unavailable" };
  }

  // Browser-only features (labels, the admin account) never reach the shared
  // folder, so a stale copy may still use them.
  if (writesWorkspace && isAppOutdated) {
    return { allowed: false, reason: "outdated-app" };
  }

  return { allowed: true, reason: null };
}
