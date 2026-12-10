import { Lock } from "lucide-react";
import type { PriorityLockState } from "../../app/usePriorityLock";
import { useLabels } from "../../data/labels/useLabels";
import "./PriorityBanner.css";

type Props = { state: Exclude<PriorityLockState, { kind: "none" }> };

/** Tells a held employee why the rest of the app is gone and how far they are. */
export function PriorityBanner({ state }: Props) {
  const labels = useLabels();
  const fileName = state.priority.fileName || state.priority.importId;
  const text =
    state.kind === "held"
      ? labels.priority_banner_progress
          .replace("{done}", String(state.progress.done))
          .replace("{total}", String(state.progress.total))
          .replace("{fileName}", fileName)
      : labels.priority_banner_checking.replace("{fileName}", fileName);
  return (
    <div className="priority-banner" role="status" dir="rtl">
      <Lock size={16} aria-hidden />
      <strong>{labels.priority_status_label}</strong>
      <span>{text}</span>
    </div>
  );
}
