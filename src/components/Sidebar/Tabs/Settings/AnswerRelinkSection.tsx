import { useEffect, useState } from "react";
import { AlertTriangle, ChevronRight, Link2 } from "lucide-react";

import {
  applyAnswerRelink,
  scanAnswerRelink,
  type RelinkPlan,
  type RelinkSkipReason,
} from "../../../../data/integrity/answerRelink";
import type { MonthFolderInfo } from "../../../../data/population/monthFolder";
import { listMonthFolders } from "../../../../data/population/populationStorage";
import { logError } from "../../../../data/storage/errorLogger";
import { useLabels } from "../../../../data/labels/useLabels";
import type { LabelKey } from "../../../../data/labels/labelsStore";
import { readSession } from "../../../../auth/authSession";
import { usePermissions } from "../../../../auth/usePermissions";
import { useWorkspace } from "../../../../data/workspace/useWorkspace";
import { ConfirmDialog } from "../../../ConfirmDialog/ConfirmDialog";
// Same look as the sibling repair tool; one stylesheet, not a copy.
import "./DecisionRepairSection.css";

type Notice = { kind: "ok" | "error" | "info"; text: string };

const SKIP_LABEL: Record<RelinkSkipReason, LabelKey> = {
  "stray-multiple-copies": "answer_relink_skip_stray_multiple",
  "stray-other-answerer": "answer_relink_skip_stray_other",
  "completed-no-answer": "answer_relink_skip_completed_no_answer",
  "replacement-answered": "answer_relink_skip_replacement_answered",
  "replacement-not-pending": "answer_relink_skip_replacement_not_pending",
  "assignee-also-answered": "answer_relink_skip_assignee_answered",
  "assignee-has-draft": "answer_relink_skip_assignee_draft",
  "multiple-answerers": "answer_relink_skip_multiple",
  "entry-replaced": "answer_relink_skip_replaced",
  "entry-completed": "answer_relink_skip_completed",
  "answers-unverifiable": "answer_relink_skip_unverifiable",
};

/**
 * Admin repair for answers that are on the share but read as "not inspected"
 * because their case moved after it was answered (`answerRelink.ts`). Scan is
 * read-only; the relink asks for confirmation and re-plans from a fresh read.
 * Gated like DecisionRepairSection (`view-error-log`: admin-only by default).
 * Own month picker for the same reason that section gives.
 */
/** Cases one apply would fix: returned (transfer), restored (replacement), recovered (old id). */
function fixCount(plan: RelinkPlan | null): number {
  return plan ? plan.relink.length + plan.restore.length + plan.recover.length : 0;
}

export function AnswerRelinkSection() {
  const { can, canMutate } = usePermissions();
  const canView = can("view-error-log");
  const canRepair = canMutate("view-error-log");
  const { directoryHandle } = useWorkspace();
  const L = useLabels();

  const [isOpen, setIsOpen] = useState(false);
  const [months, setMonths] = useState<MonthFolderInfo[]>([]);
  const [month, setMonth] = useState("");
  const [plan, setPlan] = useState<RelinkPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!isOpen || !canView || !directoryHandle) return;
    let cancelled = false;
    void listMonthFolders(directoryHandle)
      .then((found) => {
        if (cancelled) return;
        setMonths(found);
        setMonth((current) => current || (found[found.length - 1]?.folderName ?? ""));
      })
      .catch((error: unknown) => logError("settings:answer-relink-months", error));
    return () => {
      cancelled = true;
    };
  }, [isOpen, canView, directoryHandle]);

  if (!canView) return null;

  async function scan(options?: { keepNotice?: boolean }): Promise<void> {
    if (!directoryHandle || !month) return;
    setBusy(true);
    if (!options?.keepNotice) setNotice(null);
    try {
      setPlan(await scanAnswerRelink(directoryHandle, month));
    } catch (error) {
      logError("settings:answer-relink-scan", error);
      setPlan(null);
      setNotice({ kind: "error", text: L.answer_relink_failed.replace("{error}", errorText(error)) });
    } finally {
      setBusy(false);
    }
  }

  async function relink(): Promise<void> {
    if (!directoryHandle || !canRepair || !month) return;
    setBusy(true);
    setNotice(null);
    const actor = readSession()?.username ?? "";
    const result = await applyAnswerRelink(directoryHandle, month, actor, readSession()?.role);
    setBusy(false);
    setNotice(
      result.ok
        ? { kind: "ok", text: L.answer_relink_done.replace("{count}", String(result.relinked.length + result.restored.length + result.recovered.length)) }
        : { kind: "error", text: L.answer_relink_failed.replace("{error}", result.error) }
    );
    await scan({ keepNotice: true });
  }

  return (
    <section className="decision-repair-section" dir="rtl">
      <button type="button" className="decision-repair-header" onClick={() => setIsOpen((open) => !open)} aria-expanded={isOpen}>
        <ChevronRight size={16} className={isOpen ? "decision-repair-chevron-open" : ""} />
        <Link2 size={16} />
        <span>{L.answer_relink_title}</span>
        {fixCount(plan) > 0 && <span className="decision-repair-badge">{fixCount(plan)}</span>}
      </button>

      {isOpen && (
        <div className="decision-repair-body">
          <p className="decision-repair-hint">{L.answer_relink_hint}</p>
          <div className="decision-repair-controls">
            <label htmlFor="answer-relink-month">{L.decision_repair_month_label}</label>
            <select
              id="answer-relink-month"
              value={month}
              onChange={(event) => {
                setMonth(event.target.value);
                setPlan(null);
                setNotice(null);
              }}
            >
              {months.map((info) => (
                <option key={info.folderName} value={info.folderName}>{info.folderName}</option>
              ))}
            </select>
            <button type="button" className="ew-btn-secondary" onClick={() => void scan()} disabled={busy || !directoryHandle || !month}>
              {busy ? L.decision_repair_scanning : L.decision_repair_scan_btn}
            </button>
            {canRepair && fixCount(plan) > 0 && (
              <button type="button" className="ew-btn-secondary" disabled={busy} onClick={() => setConfirming(true)}>
                {L.answer_relink_apply_btn.replace("{count}", String(fixCount(plan)))}
              </button>
            )}
          </div>

          {notice && (
            <p className={`decision-repair-notice decision-repair-notice-${notice.kind}`} role="status">
              {notice.kind === "error" && <AlertTriangle size={14} />}
              {notice.text}
            </p>
          )}

          {plan && fixCount(plan) === 0 && plan.skipped.length === 0 && (
            <p className="decision-repair-empty">{L.answer_relink_none}</p>
          )}

          {plan && fixCount(plan) + plan.skipped.length > 0 && (
            <table className="decision-repair-table">
              <thead>
                <tr>
                  <th>{L.answer_relink_col_case}</th>
                  <th>{L.answer_relink_col_answered_by}</th>
                  <th>{L.answer_relink_col_holder}</th>
                  <th>{L.answer_relink_col_action}</th>
                </tr>
              </thead>
              <tbody>
                {plan.relink.map((c) => (
                  <tr key={`r-${c.xrayImageId}`}>
                    <td>{c.xrayImageId}</td>
                    <td>{c.answeredBy}</td>
                    <td>{c.currentAssignee}</td>
                    <td>{L.answer_relink_action_return.replace("{to}", c.answeredBy)}</td>
                  </tr>
                ))}
                {plan.restore.map((c) => (
                  <tr key={`x-${c.xrayImageId}`}>
                    <td>{c.xrayImageId}</td>
                    <td>{c.assignee}</td>
                    <td>{c.assignee}</td>
                    <td>{L.answer_restore_action.replace("{replacement}", c.replacementId)}</td>
                  </tr>
                ))}
                {plan.recover.map((c) => (
                  <tr key={`v-${c.xrayImageId}`}>
                    <td>{c.xrayImageId}</td>
                    <td>{c.assignee}</td>
                    <td>{c.assignee}</td>
                    <td>{L.answer_recover_action}</td>
                  </tr>
                ))}
                {plan.skipped.map((s) => (
                  <tr key={`s-${s.xrayImageId}`} className="decision-repair-row-blocked">
                    <td>{s.xrayImageId}</td>
                    <td>{s.answeredBy.join("، ")}</td>
                    <td>{s.currentAssignee}</td>
                    <td>{L[SKIP_LABEL[s.reason]]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {confirming && plan && (
        <ConfirmDialog
          open
          title={L.answer_relink_confirm_title}
          message={L.answer_relink_confirm_body.replace("{count}", String(fixCount(plan)))}
          confirmLabel={L.answer_relink_apply_btn.replace("{count}", String(fixCount(plan)))}
          onConfirm={() => {
            setConfirming(false);
            void relink();
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
