import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getAppVersionGateState,
  subscribeToAppVersionGate,
} from "../data/storage/appVersionGate";
import { isReadOnlyMode } from "../data/storage/readOnlyMode";
import { useWorkspace } from "../data/workspace/useWorkspace";
import { readSession } from "./authSession";
import type { AuthRole } from "./authTypes";
import {
  getMutationCapability,
  type MutationCapability,
} from "./mutationCapability";
import {
  canRoleAccessTab,
  FEATURE_TAB_LOOKUP,
  hasFeature,
  hasRolePermission,
  isTabRestrictedForRole,
  readUserManagementState,
  subscribeToUserManagementChanges,
  type FeaturePermission,
  type PermissionLevel,
  type RolePermission,
} from "./userManagement";

export type UsePermissionsResult = {
  role: AuthRole;
  username: string;
  /**
   * True if the current role has at least `min` access on the tab.
   * Checks the tab permission matrix (Matrix A).
   */
  canAccessTab: (tabId: string, min?: Exclude<PermissionLevel, "none">) => boolean;
  /**
   * True if the current role has this feature enabled AND the parent tab
   * is not blocked. Cascade: page=none → all features on that page return false.
   */
  can: (featureId: string) => boolean;
  /**
   * Authorizes a state-changing command. Unlike `can`, this requires edit
   * access on the parent page and rejects the global read-only/demo mode.
   */
  canMutate: (featureId: string) => boolean;
  getMutationCapability: (featureId: string) => MutationCapability;
  permissions: RolePermission[];
  featurePermissions: FeaturePermission[];
};

const GUEST_FALLBACK: UsePermissionsResult = {
  role: "guest",
  username: "",
  canAccessTab: () => false,
  can: () => false,
  canMutate: () => false,
  getMutationCapability: () => ({ allowed: false, reason: "page-not-editable" }),
  permissions: [],
  featurePermissions: [],
};

export function usePermissions(): UsePermissionsResult {
  const [, forceUpdate] = useState(0);
  const { directoryHandle, status: workspaceStatus } = useWorkspace();

  useEffect(() => {
    return subscribeToUserManagementChanges(() => forceUpdate((n) => n + 1));
  }, []);
  // Re-render when the minimum-version gate moves (a sync run read a new
  // minimum), so `canMutate` stops offering writes the storage layer refuses.
  const versionGate = useSyncExternalStore(subscribeToAppVersionGate, getAppVersionGateState);

  const session = readSession();
  if (!session) return GUEST_FALLBACK;

  const state = readUserManagementState();
  const { role, username } = session;
  const mutationCapability = (featureId: string) =>
    getMutationCapability({
      role,
      featureId,
      permissions: state.permissions,
      featurePermissions: state.featurePermissions,
      // Demo sessions are WRITABLE (2026-08-26): every mutation runs for real
      // against the in-memory demo workspace, so mode "demo" no longer forces
      // read-only. `isReadOnlyMode()` stays as the storage-level guard for any
      // future surface that genuinely needs a frozen session.
      isReadOnly: isReadOnlyMode(),
      workspaceReady:
        workspaceStatus === "ready" && directoryHandle !== null,
      isAppOutdated: versionGate.outdated && !versionGate.exempt,
    });

  return {
    role,
    username,
    canAccessTab: (tabId, min = "view") =>
      // B1 (sub-tab role ceilings): a tab or sub-tab's code-defined ceiling caps
      // what the matrix can ever grant, independent of its parent (e.g.
      // reports/kpi vs. reports). canRoleAccessTab owns that rule so every
      // consumer of canAccessTab/TabGuard gets it for free, not just the sidebar.
      canRoleAccessTab(state.permissions, role, tabId, min),
    can: (featureId) => {
      // Cascade: if the parent tab has no access, block the feature regardless
      // of what the feature toggle says.
      const tabId = FEATURE_TAB_LOOKUP[featureId];
      // Same ceiling rule canAccessTab applies: a matrix row outside the tab's code
      // ceiling can never open the page, so it must not light up the page's features
      // either (getMutationCapability enforces the same for mutations).
      if (tabId && isTabRestrictedForRole(role, tabId)) return false;
      if (tabId && !hasRolePermission(state.permissions, role, tabId)) {
        return false;
      }
      return hasFeature(state.featurePermissions, role, featureId);
    },
    canMutate: (featureId) => mutationCapability(featureId).allowed,
    getMutationCapability: mutationCapability,
    permissions: state.permissions,
    featurePermissions: state.featurePermissions,
  };
}
