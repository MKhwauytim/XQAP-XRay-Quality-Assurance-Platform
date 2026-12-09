import { useEffect, useState } from "react";
import { readUserManagementState, subscribeToUserManagementChanges } from "../../../../auth/userManagement";
import type { AdhocRecord } from "../../../../data/adhocImport/adhocImportModel";
import { fileCaseScope, loadPreviouslyAttachedCases, type FileCaseScope } from "../../../../data/adhocImport/adhocPriorImports";
import { useLabels } from "../../../../data/labels/useLabels";
import { applyPriorityToUsers } from "../../../../data/priorityLock/priorityLockActions";
import type { DirectoryHandleLike } from "../../../../data/storage/fileSystemAccess";
import { logError } from "../../../../data/storage/errorLogger";

type Props = {
  directoryHandle: DirectoryHandleLike;
  record: AdhocRecord;
  operator: string;
};

/**
 * «أولوية قصوى» for one file (admin only): holds every employee assigned one of
 * the file's cases — its own rows and the ones an earlier import already
 * attached — to those cases until each has a result, or releases them.
 */
export function PriorityPanel({ directoryHandle, record, operator }: Props) {
  const L = useLabels();
  // Keyed on the record itself: after an assign or exclude the old scope must
  // not be offered (and persisted into the users' priority) while the new one loads.
  const [scope, setScope] = useState<{ record: AdhocRecord; value: FileCaseScope } | null>(null);
  const [users, setUsers] = useState(() => readUserManagementState().users);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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

  async function run(set: boolean): Promise<void> {
    if (!current) return;
    setBusy(true);
    setNotice(null);
    try {
      const priority = set
        ? { importId: record.importId, fileName: record.fileName, setBy: operator, setAt: new Date().toISOString(), cases: current.cases }
        : null;
      const targets = set ? current.assignees : heldHere.map((user) => user.username);
      const count = await applyPriorityToUsers(directoryHandle, targets, priority, operator);
      setNotice((set ? L.priority_set_done : L.priority_clear_done).replace("{count}", String(count)));
    } catch (error) {
      logError("adhocImport:priority", error);
      setNotice(L.priority_failed.replace("{error}", error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  }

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
            <button type="button" className="ui-btn ui-btn--danger" disabled={busy} onClick={() => void run(true)}>
              {L.priority_set_button}
            </button>
            {heldHere.length > 0 && (
              <button type="button" className="ui-btn ui-btn--secondary" disabled={busy} onClick={() => void run(false)}>
                {L.priority_clear_button} ({heldHere.length})
              </button>
            )}
          </div>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
