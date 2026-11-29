import { useState, useSyncExternalStore } from "react";
import { ShieldAlert } from "lucide-react";

import { readRealSession } from "../../../../auth/authSession";
import { usePermissions } from "../../../../auth/usePermissions";
import { recordAction } from "../../../../data/audit/actionLog";
import { useLabels } from "../../../../data/labels/useLabels";
import {
  getAppVersionGateState,
  RUNNING_APP_VERSION,
  subscribeToAppVersionGate,
} from "../../../../data/storage/appVersionGate";
import { logError } from "../../../../data/storage/errorLogger";
import { saveMinAppVersion } from "../../../../data/workspace/syncSettings";
import { useWorkspace } from "../../../../data/workspace/useWorkspace";
import { refreshSyncIntervalFromDisk } from "../../../../data/workspace/workspaceSync";
import { ConfirmDialog } from "../../../ConfirmDialog/ConfirmDialog";
// Same admin-settings card as SyncIntervalSection, its sibling setting.
import "./AdminAccountSection.css";

const MIN_APP_VERSION_FEATURE = "settings.minAppVersion";

type PendingChange = "set" | "clear" | null;
type Feedback = { type: "ok" | "error"; text: string } | null;

/**
 * Admin-only control for the workspace's minimum app version
 * (`appVersionGate.ts`). Deliberately offers no free-text entry: the admin can
 * only adopt the version they are running, or clear the minimum — so a typo
 * can never lock the department out. Gated on the REAL session like
 * SyncIntervalSection, and through `canMutate` at render and in the handler.
 */
export function MinAppVersionSection() {
  const labels = useLabels();
  const realSession = readRealSession();
  const isRealAdmin = realSession?.role === "admin" && realSession.mode !== "demo";
  const { directoryHandle } = useWorkspace();
  const { canMutate } = usePermissions();
  const gate = useSyncExternalStore(subscribeToAppVersionGate, getAppVersionGateState);
  const [pending, setPending] = useState<PendingChange>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  if (!isRealAdmin) return null;

  const canEdit = canMutate(MIN_APP_VERSION_FEATURE) && !isSaving;
  const { username, role: actorRole } = realSession;

  async function apply(change: Exclude<PendingChange, null>): Promise<void> {
    setPending(null);
    if (!canMutate(MIN_APP_VERSION_FEATURE)) {
      setFeedback({ type: "error", text: labels.settings_min_version_no_permission });
      return;
    }
    if (!directoryHandle) {
      setFeedback({ type: "error", text: labels.settings_min_version_no_workspace });
      return;
    }
    const next = change === "set" ? RUNNING_APP_VERSION : null;
    setIsSaving(true);
    setFeedback(null);
    try {
      const result = await saveMinAppVersion(directoryHandle, next, username);
      if (!result.ok) {
        setFeedback({ type: "error", text: result.error || labels.settings_min_version_save_failed });
        return;
      }
      const previous = gate.minVersion;
      // Apply on THIS client now; others pick it up on their next sync run.
      await refreshSyncIntervalFromDisk(directoryHandle);
      recordAction(directoryHandle, username, actorRole, "min-app-version-changed", {
        details: { previousVersion: previous, nextVersion: next },
      });
      const text = next === null ? labels.settings_min_version_cleared : labels.settings_min_version_saved;
      setFeedback({ type: "ok", text });
    } catch (error) {
      logError("settings.minAppVersion.save", error);
      setFeedback({ type: "error", text: labels.settings_min_version_save_failed });
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="admin-account-section" dir="rtl">
      <div className="admin-account-header is-open">
        <span className="admin-account-icon"><ShieldAlert size={16} /></span>
        <span className="admin-account-title">{labels.settings_min_version_title}</span>
      </div>
      <div className="admin-account-body">
        <p className="admin-account-note">{labels.settings_min_version_note}</p>
        <p className="admin-account-note">
          {labels.settings_min_version_current.replace(
            "{version}",
            gate.minVersion ?? labels.settings_min_version_none
          )}
        </p>
        <p className="admin-account-note">
          {labels.settings_min_version_running.replace("{version}", RUNNING_APP_VERSION)}
        </p>
        <button
          type="button"
          className="admin-account-save-btn"
          onClick={() => setPending("set")}
          disabled={!canEdit}
        >
          {labels.settings_min_version_set}
        </button>
        <button
          type="button"
          className="ew-btn-secondary"
          onClick={() => setPending("clear")}
          disabled={!canEdit || gate.minVersion === null}
        >
          {labels.settings_min_version_clear}
        </button>
        {feedback && (
          <p
            className={`admin-account-feedback ${feedback.type}`}
            role={feedback.type === "error" ? "alert" : "status"}
          >
            {feedback.text}
          </p>
        )}
      </div>
      <ConfirmDialog
        open={pending !== null}
        danger={pending === "set"}
        title={
          pending === "clear"
            ? labels.settings_min_version_confirm_clear_title
            : labels.settings_min_version_confirm_set_title
        }
        message={
          <p>
            {pending === "clear"
              ? labels.settings_min_version_confirm_clear
              : labels.settings_min_version_confirm_set.replace("{version}", RUNNING_APP_VERSION)}
          </p>
        }
        confirmLabel={
          pending === "clear" ? labels.settings_min_version_clear : labels.settings_min_version_set
        }
        onConfirm={() => {
          if (pending) void apply(pending);
        }}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
