import { useEffect, useState } from "react";
import type { UserPriority } from "../../auth/authTypes";
import { readUserManagementState, subscribeToUserManagementChanges } from "../../auth/userManagement";
import { useLabels } from "../../data/labels/useLabels";
import {
  scanPriorityDuplicates,
  type DuplicateProgress,
  type DuplicateResult,
  type DuplicateScan,
} from "../../data/priorityLock/priorityDuplicateActions";
import { setPriorityReviewed } from "../../data/priorityLock/priorityLockActions";
import type { DirectoryHandleLike } from "../../data/storage/fileSystemAccess";
import { logError } from "../../data/storage/errorLogger";
import { ConfirmDialog } from "../ConfirmDialog/ConfirmDialog";
import { PriorityDuplicatesDialog } from "./PriorityDuplicatesDialog";

type Props = { directoryHandle: DirectoryHandleLike; actor: string };

const reviewKey = (p: UserPriority) => `${p.importId}@${p.setAt}`;

/** The first hold no admin has reviewed for copies elsewhere, with everyone it holds. */
function firstUnreviewed(users: ReturnType<typeof readUserManagementState>["users"], dismissed: ReadonlySet<string>) {
  const held = users.filter((u) => u.priority && !u.priority.duplicatesCheckedAt && !dismissed.has(reviewKey(u.priority)));
  const priority = held[0]?.priority;
  if (!priority) return null;
  return { priority, usernames: held.filter((u) => reviewKey(u.priority!) === reviewKey(priority)).map((u) => u.username) };
}

/**
 * On an admin's sign-in: a hold set before copies elsewhere were reviewed (or
 * by an older build) is scanned, and the admin is shown what settling it would
 * do. Nothing is written until they approve; «لاحقاً» asks again next sign-in.
 * A hold with no copies anywhere is just marked reviewed.
 */
export function PriorityDuplicatesPrompt({ directoryHandle, actor }: Props) {
  const L = useLabels();
  const [users, setUsers] = useState(() => readUserManagementState().users);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<{ key: string; scan: DuplicateScan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DuplicateProgress | null>(null);
  const [done, setDone] = useState<DuplicateResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => subscribeToUserManagementChanges(() => setUsers(readUserManagementState().users)), []);

  const pending = firstUnreviewed(users, dismissed);
  const pendingKey = pending ? reviewKey(pending.priority) : null;

  useEffect(() => {
    if (!pending || pendingKey === null) return;
    let live = true;
    void (async () => {
      try {
        const scan = await scanPriorityDuplicates(directoryHandle, pending.priority, actor);
        if (!live) return;
        if (scan.summary.cases > 0) setShown({ key: pendingKey, scan });
        else await setPriorityReviewed(directoryHandle, pending.usernames, pending.priority, actor, false);
      } catch (cause) {
        logError("priorityDuplicates:scan", cause);
        if (live) setDismissed((d) => new Set([...d, pendingKey]));
      }
    })();
    return () => { live = false; };
    // `pending` is read through `pendingKey`: a fresh roster object for the same hold must not rescan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey, directoryHandle, actor]);

  if (done) {
    return (
      <ConfirmDialog
        open
        hideConfirm
        title={L.priority_duplicates_result_title}
        message={L.priority_duplicates_done
          .replace("{copied}", String(done.copied))
          .replace("{pulled}", String(done.pulled))
          .replace("{skipped}", String(done.skipped))}
        cancelLabel={L.priority_duplicates_close}
        onConfirm={() => setDone(null)}
        onCancel={() => setDone(null)}
      />
    );
  }
  if (!shown || !pending || shown.key !== pendingKey) return null;

  async function confirm(): Promise<void> {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const { result } = await setPriorityReviewed(directoryHandle, pending.usernames, pending.priority, actor, true, {
        scan: shown?.scan,
        onProgress: setProgress,
      });
      setShown(null);
      setDone(result);
    } catch (cause) {
      logError("priorityDuplicates:apply", cause);
      setError(L.priority_duplicates_failed.replace("{error}", cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <PriorityDuplicatesDialog
      scan={shown.scan}
      fileName={pending.priority.fileName || pending.priority.importId}
      users={users}
      busy={busy}
      progress={progress}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={() => {
        setDismissed((d) => new Set([...d, shown.key]));
        setShown(null);
      }}
    />
  );
}
