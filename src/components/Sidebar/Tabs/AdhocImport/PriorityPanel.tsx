import { useEffect, useState } from "react";
import type { UserPriority } from "../../../../auth/authTypes";
import { readUserManagementState, subscribeToUserManagementChanges } from "../../../../auth/userManagement";
import { PriorityDuplicatesDialog } from "../../../PriorityDuplicates/PriorityDuplicatesDialog";
import { progressText } from "../../../PriorityDuplicates/progressText";
import type { AdhocRecord } from "../../../../data/adhocImport/adhocImportModel";
import { fileCaseScope, loadPreviouslyAttachedCases, type FileCaseScope } from "../../../../data/adhocImport/adhocPriorImports";
import type { Labels } from "../../../../data/labels/labelsStore";
import { useLabels } from "../../../../data/labels/useLabels";
import {
  scanPriorityDuplicates,
  type DuplicateProgress,
  type DuplicateResult,
  type DuplicateScan,
} from "../../../../data/priorityLock/priorityDuplicateActions";
import { applyPriorityToUsers, setPriorityReviewed } from "../../../../data/priorityLock/priorityLockActions";
import type { DirectoryHandleLike } from "../../../../data/storage/fileSystemAccess";
import { logError } from "../../../../data/storage/errorLogger";

type Props = {
  directoryHandle: DirectoryHandleLike;
  record: AdhocRecord;
  operator: string;
};

type Preview = { priority: UserPriority; assignees: string[]; scan: DuplicateScan };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The held file's last duplicates review, for following up after the dialog is gone. */
function reviewText(L: Labels, priority: UserPriority | undefined): string | null {
  if (!priority) return null;
  if (!priority.duplicatesCheckedAt) return L.priority_duplicates_not_reviewed;
  const result = priority.duplicatesResult ?? { copied: 0, pulled: 0, skipped: 0 };
  return L.priority_duplicates_last_review
    .replace("{date}", new Date(priority.duplicatesCheckedAt).toLocaleString("ar-SA"))
    .replace("{copied}", String(result.copied))
    .replace("{pulled}", String(result.pulled))
    .replace("{skipped}", String(result.skipped));
}

function setDoneText(L: Labels, count: number, result: DuplicateResult | null): string {
  const set = L.priority_set_done.replace("{count}", String(count));
  if (!result) return `${set} ${L.priority_duplicates_none}`;
  const settled = L.priority_duplicates_done
    .replace("{copied}", String(result.copied))
    .replace("{pulled}", String(result.pulled))
    .replace("{skipped}", String(result.skipped));
  return `${set} ${settled}`;
}

/**
 * «أولوية قصوى» for one file (admin only): holds every employee assigned one of
 * the file's cases — its own rows and the ones an earlier import already
 * attached — to those cases until each has a result, or releases them. Setting
 * it first shows where the same images also are and what settling them would
 * do (see `priorityDuplicates.ts`); nothing is written until the admin approves.
 */
export function PriorityPanel({ directoryHandle, record, operator }: Props) {
  const L = useLabels();
  // Keyed on the record itself: after an assign or exclude the old scope must
  // not be offered (and persisted into the users' priority) while the new one loads.
  const [scope, setScope] = useState<{ record: AdhocRecord; value: FileCaseScope } | null>(null);
  const [users, setUsers] = useState(() => readUserManagementState().users);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [progress, setProgress] = useState<DuplicateProgress | null>(null);
  useEffect(() => subscribeToUserManagementChanges(() => setUsers(readUserManagementState().users)), []);

  useEffect(() => {
    let live = true;
    loadPreviouslyAttachedCases(directoryHandle, record.importId)
      .then((attached) => { if (live) setScope({ record, value: fileCaseScope(record, attached) }); })
      .catch((error: unknown) => logError("adhocImport:priorityScope", error));
    return () => { live = false; };
  }, [directoryHandle, record]);

  const current = scope?.record === record ? scope.value : null;
  const heldHere = users.filter((user) => user.priority?.importId === record.importId);

  async function guarded(task: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      logError("adhocImport:priority", error);
      setNotice(L.priority_failed.replace("{error}", errorText(error)));
    } finally {
      setBusy(false);
    }
  }

  const clear = () => guarded(async () => {
    setNotice(null);
    const count = await applyPriorityToUsers(directoryHandle, heldHere.map((user) => user.username), null, operator);
    setNotice(L.priority_clear_done.replace("{count}", String(count)));
  });

  const review = () => guarded(async () => {
    if (!current) return;
    const priority = { importId: record.importId, fileName: record.fileName, setBy: operator, setAt: new Date().toISOString(), cases: current.cases };
    setNotice(L.priority_duplicates_checking);
    const scan = await scanPriorityDuplicates(directoryHandle, priority, operator, (p) => setNotice(progressText(L, p)));
    if (scan.summary.cases > 0) {
      setNotice(null);
      setPreviewError(null);
      setPreview({ priority, assignees: current.assignees, scan });
      return;
    }
    const { count } = await setPriorityReviewed(directoryHandle, current.assignees, priority, operator, false);
    setNotice(setDoneText(L, count, null));
  });

  async function approve(): Promise<void> {
    if (!preview) return;
    setBusy(true);
    setPreviewError(null);
    try {
      const { count, result } = await setPriorityReviewed(directoryHandle, preview.assignees, preview.priority, operator, true, {
        scan: preview.scan,
        onProgress: setProgress,
      });
      setPreview(null);
      setNotice(setDoneText(L, count, result));
    } catch (error) {
      logError("adhocImport:priorityDuplicates", error);
      setPreviewError(L.priority_duplicates_failed.replace("{error}", errorText(error)));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const lastReview = reviewText(L, heldHere[0]?.priority);

  return (
    <section className="adhoc-priority-panel" dir="rtl">
      <h3>{L.priority_status_label}</h3>
      {current === null ? (
        <p>{L.priority_scope_loading}</p>
      ) : current.assignees.length === 0 ? (
        <p>{L.priority_no_assignees}</p>
      ) : (
        <>
          <p>{L.priority_scope_summary.replace("{cases}", String(current.cases.length)).replace("{users}", String(current.assignees.length))}</p>
          <div className="adhoc-priority-actions">
            <button type="button" className="ui-btn ui-btn--danger" disabled={busy} onClick={() => void review()}>
              {L.priority_set_button}
            </button>
            {heldHere.length > 0 && (
              <button type="button" className="ui-btn ui-btn--secondary" disabled={busy} onClick={() => void clear()}>
                {L.priority_clear_button} ({heldHere.length})
              </button>
            )}
          </div>
        </>
      )}
      {lastReview && <p className="adhoc-priority-review">{lastReview}</p>}
      {notice && <p role="status">{notice}</p>}
      {preview && (
        <PriorityDuplicatesDialog
          scan={preview.scan}
          fileName={record.fileName}
          users={users}
          busy={busy}
          progress={progress}
          error={previewError}
          onConfirm={() => void approve()}
          onCancel={() => setPreview(null)}
        />
      )}
    </section>
  );
}
