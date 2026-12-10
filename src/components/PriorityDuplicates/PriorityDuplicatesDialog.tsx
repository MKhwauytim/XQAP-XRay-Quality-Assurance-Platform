import type { ManagedLoginUser } from "../../auth/userManagement";
import { ConfirmDialog } from "../ConfirmDialog/ConfirmDialog";
import type { Labels } from "../../data/labels/labelsStore";
import { useLabels } from "../../data/labels/useLabels";
import type { DuplicateProgress, DuplicateScan } from "../../data/priorityLock/priorityDuplicateActions";
import type { DuplicateSkipReason } from "../../data/priorityLock/priorityDuplicates";
import { progressText } from "./progressText";
import "./PriorityDuplicatesDialog.css";

type Props = {
  scan: DuplicateScan;
  fileName: string;
  users: readonly ManagedLoginUser[];
  busy: boolean;
  progress: DuplicateProgress | null;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

function skipText(L: Labels, reason: DuplicateSkipReason): string {
  if (reason === "month-closed") return L.priority_duplicates_skip_month_closed;
  if (reason === "answers-unverifiable") return L.priority_duplicates_skip_answers_unverifiable;
  if (reason === "completed-no-result") return L.priority_duplicates_skip_completed_no_result;
  return L.priority_duplicates_skip_several_assignees;
}

/**
 * The preview an admin approves before anything moves: where the held file's
 * cases also are, how many are answered there, and what will happen — which
 * results are carried over and whose cases are taken.
 */
export function PriorityDuplicatesDialog({ scan, fileName, users, busy, progress, error, onConfirm, onCancel }: Props) {
  const L = useLabels();
  const { summary, folderLabels } = scan;
  const nameOf = (username: string) => users.find((u) => u.username === username)?.displayName || username;
  const actions = [
    ...(summary.copied > 0 ? [L.priority_duplicates_will_copy.replace("{count}", String(summary.copied))] : []),
    ...summary.pulledFrom.map((p) => L.priority_duplicates_will_pull.replace("{count}", String(p.count)).replace("{user}", nameOf(p.username))),
    ...summary.skipped.map((s) => L.priority_duplicates_will_skip.replace("{count}", String(s.count)).replace("{reason}", skipText(L, s.reason))),
  ];
  const message = (
    <div className="priority-duplicates" dir="rtl">
      <p>{L.priority_duplicates_intro.replace("{cases}", String(summary.cases)).replace("{file}", fileName)}</p>
      <ul>
        {summary.folders.map((f) => (
          <li key={f.folder}>
            {L.priority_duplicates_folder_row
              .replace("{folder}", folderLabels[f.folder] ?? f.folder)
              .replace("{copies}", String(f.copies))
              .replace("{finished}", String(f.finished))
              .replace("{unfinished}", String(f.unfinished))}
          </li>
        ))}
      </ul>
      <p><strong>{L.priority_duplicates_will}</strong></p>
      <ul>{actions.length > 0 ? actions.map((text) => <li key={text}>{text}</li>) : <li>{L.priority_duplicates_nothing}</li>}</ul>
      {busy && <p role="status" className="priority-duplicates-progress">{progressText(L, progress)}</p>}
      {error && <p role="alert" className="priority-duplicates-error">{error}</p>}
    </div>
  );
  return (
    <ConfirmDialog
      open
      title={L.priority_duplicates_title}
      message={message}
      confirmLabel={busy ? L.priority_duplicates_running : L.priority_duplicates_confirm}
      cancelLabel={L.priority_duplicates_later}
      onConfirm={() => { if (!busy) onConfirm(); }}
      onCancel={() => { if (!busy) onCancel(); }}
    />
  );
}
