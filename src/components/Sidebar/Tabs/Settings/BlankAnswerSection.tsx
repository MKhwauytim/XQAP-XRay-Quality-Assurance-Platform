import { useEffect, useState } from "react";
import { AlertTriangle, ChevronRight, Stethoscope } from "lucide-react";

import {
  BLANK_ANSWER_CAUSES,
  applyBlankAnswerRestore,
  scanBlankAnswers,
  type BlankAnswerCase,
  type BlankAnswerCause,
} from "../../../../data/integrity/blankAnswerDiagnosis";
import type { MonthFolderInfo } from "../../../../data/population/monthFolder";
import { listMonthFolders } from "../../../../data/population/populationStorage";
import { logError } from "../../../../data/storage/errorLogger";
import { useLabels } from "../../../../data/labels/useLabels";
import type { LabelKey } from "../../../../data/labels/labelsStore";
import { usePermissions } from "../../../../auth/usePermissions";
import { useWorkspace } from "../../../../data/workspace/useWorkspace";
import { ConfirmDialog } from "../../../ConfirmDialog/ConfirmDialog";
import "./DecisionRepairSection.css";

type Notice = { kind: "ok" | "error"; text: string };

const CAUSE_LABEL: Record<BlankAnswerCause, LabelKey> = {
  "answer-under-old-id": "blank_answer_cause_old_id",
  "no-answer": "blank_answer_cause_no_answer",
  "empty-values": "blank_answer_cause_empty_values",
  "template-missing": "blank_answer_cause_template_missing",
  "fields-not-in-template": "blank_answer_cause_fields_not_in_template",
  unknown: "blank_answer_cause_unknown",
};

/**
 * Admin diagnosis for rows shown «مكتملة» with every answer column «—»
 * (`blankAnswerDiagnosis.ts`). Shows counts per cause only, so the result can
 * be reported without sharing data. Gated like the sibling repair sections.
 */
export function BlankAnswerSection() {
  const { can, canMutate } = usePermissions();
  const canView = can("view-error-log");
  const canRepair = canMutate("view-error-log");
  const { directoryHandle } = useWorkspace();
  const L = useLabels();

  const [isOpen, setIsOpen] = useState(false);
  const [months, setMonths] = useState<MonthFolderInfo[]>([]);
  const [month, setMonth] = useState("");
  const [cases, setCases] = useState<BlankAnswerCase[] | null>(null);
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
      .catch((error: unknown) => logError("settings:blank-answer-months", error));
    return () => {
      cancelled = true;
    };
  }, [isOpen, canView, directoryHandle]);

  if (!canView) return null;

  const recoverable = cases?.filter((c) => c.fix).length ?? 0;

  async function scan(options?: { keepNotice?: boolean }): Promise<void> {
    if (!directoryHandle || !month) return;
    setBusy(true);
    if (!options?.keepNotice) setNotice(null);
    try {
      setCases((await scanBlankAnswers(directoryHandle, month)).cases);
    } catch (error) {
      logError("settings:blank-answer-scan", error);
      setCases(null);
      setNotice({ kind: "error", text: L.blank_answer_failed.replace("{error}", errorText(error)) });
    } finally {
      setBusy(false);
    }
  }

  async function restore(): Promise<void> {
    if (!directoryHandle || !canRepair || !month) return;
    setBusy(true);
    setNotice(null);
    const result = await applyBlankAnswerRestore(directoryHandle, month);
    setBusy(false);
    setNotice(
      result.ok
        ? { kind: "ok", text: L.blank_answer_done.replace("{count}", String(result.restored)) }
        : { kind: "error", text: L.blank_answer_failed.replace("{error}", result.error) }
    );
    await scan({ keepNotice: true });
  }

  return (
    <section className="decision-repair-section" dir="rtl">
      <button type="button" className="decision-repair-header" onClick={() => setIsOpen((open) => !open)} aria-expanded={isOpen}>
        <ChevronRight size={16} className={isOpen ? "decision-repair-chevron-open" : ""} />
        <Stethoscope size={16} />
        <span>{L.blank_answer_title}</span>
        {cases && cases.length > 0 && <span className="decision-repair-badge">{cases.length}</span>}
      </button>

      {isOpen && (
        <div className="decision-repair-body">
          <p className="decision-repair-hint">{L.blank_answer_hint}</p>
          <div className="decision-repair-controls">
            <label htmlFor="blank-answer-month">{L.decision_repair_month_label}</label>
            <select
              id="blank-answer-month"
              value={month}
              onChange={(event) => {
                setMonth(event.target.value);
                setCases(null);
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
            {canRepair && recoverable > 0 && (
              <button type="button" className="ew-btn-secondary" disabled={busy} onClick={() => setConfirming(true)}>
                {L.blank_answer_restore_btn.replace("{count}", String(recoverable))}
              </button>
            )}
          </div>

          {notice && (
            <p className={`decision-repair-notice decision-repair-notice-${notice.kind}`} role="status">
              {notice.kind === "error" && <AlertTriangle size={14} />}
              {notice.text}
            </p>
          )}

          {cases && cases.length === 0 && <p className="decision-repair-empty">{L.blank_answer_none}</p>}

          {cases && cases.length > 0 && (
            <table className="decision-repair-table">
              <thead>
                <tr>
                  <th>{L.blank_answer_col_cause}</th>
                  <th>{L.blank_answer_col_count}</th>
                  <th>{L.blank_answer_col_recoverable}</th>
                </tr>
              </thead>
              <tbody>
                {BLANK_ANSWER_CAUSES.map((cause) => {
                  const ofCause = cases.filter((c) => c.cause === cause);
                  if (ofCause.length === 0) return null;
                  return (
                    <tr key={cause}>
                      <td>{L[CAUSE_LABEL[cause]]}</td>
                      <td>{ofCause.length}</td>
                      <td>{ofCause.filter((c) => c.fix).length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          open
          title={L.blank_answer_title}
          message={L.blank_answer_confirm_body.replace("{count}", String(recoverable))}
          confirmLabel={L.blank_answer_restore_btn.replace("{count}", String(recoverable))}
          onConfirm={() => {
            setConfirming(false);
            void restore();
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
