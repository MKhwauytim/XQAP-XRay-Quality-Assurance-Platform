/**
 * Re-link answers that read as "not inspected" because their case moved after
 * it was answered (field report 2026-11-29).
 *
 * An answer is filed under the employee who wrote it (`answeredBy`, their own
 * answer chain). A transfer approved after that answer, or a direct
 * reassignment, gives the case to someone else, and every view joins answers on
 * `${xrayImageId}::${entry.assignedTo}`, so the finished work disappears from
 * everyone's screens. The answer itself is intact on the share.
 *
 * The repair returns each such case to whoever answered it with one ordinary
 * `reassigned` event: ownership follows the work, authorship is untouched, the
 * quota moves with it, and no answer is copied, moved or rewritten. No new
 * on-disk shape, so no migration. Admin-triggered only (never from a read path),
 * re-planned from a fresh read right before writing, and idempotent: after the
 * relink the case belongs to its answerer, so a rerun plans nothing.
 *
 * Cases it cannot decide safely are reported, never touched:
 *  - the current assignee answered (or started) it too;
 *  - more than one other employee answered it;
 *  - the case was replaced (`replaced` is terminal in the fold) or closed;
 *  - the current assignee's answers could not all be read.
 */

import { appendWorkspaceAction } from "../audit/actionLog";
import { loadAllEmployeeFiles } from "../answers/answerStorage";
import type { EmployeeAnswerFile, ItemAnswer } from "../answers/answerTypes";
import { answerUserKey } from "../answers/answerUser";
import {
  appendDistributionEvents,
  loadDistributionLog,
  refreshDistributionCacheAfterWrite,
} from "../distribution/distributionStorage";
import { buildReassignEvent, deriveCurrentDistribution } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { MonthClosedError, ensureMonthWritable } from "../population/monthLock";
import { loadSampleMaster } from "../sampling/sampleStorage";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { getLabels } from "../labels/labelsStore";

export type RelinkCandidate = {
  xrayImageId: string;
  /** Who holds the case now and would lose it. */
  currentAssignee: string;
  /** Who answered it, and gets it back. */
  answeredBy: string;
  submittedAt: string | null;
};

export type RelinkSkipReason =
  | "assignee-also-answered"
  | "assignee-has-draft"
  | "multiple-answerers"
  | "entry-replaced"
  | "entry-completed"
  | "answers-unverifiable";

export type RelinkSkip = { xrayImageId: string; currentAssignee: string; answeredBy: string[]; reason: RelinkSkipReason };

export type RelinkPlan = { relink: RelinkCandidate[]; skipped: RelinkSkip[] };

type Answered = { owner: string; item: ItemAnswer };

/** Every answer item per case, with the employee whose chain it came from. */
function answersByCase(files: readonly EmployeeAnswerFile[]): Map<string, Answered[]> {
  const byCase = new Map<string, Answered[]>();
  for (const file of files) {
    for (const item of file.items) {
      const list = byCase.get(item.xrayImageId) ?? [];
      list.push({ owner: item.answeredBy || file.username, item });
      byCase.set(item.xrayImageId, list);
    }
  }
  return byCase;
}

function skipReason(
  entry: DistributionEntry,
  own: Answered | undefined,
  foreignOwners: string[],
  assigneeUnreadable: boolean
): RelinkSkipReason | null {
  if (entry.status === "replaced") return "entry-replaced";
  if (entry.status === "completed") return "entry-completed";
  if (own?.item.status === "submitted") return "assignee-also-answered";
  if (own) return "assignee-has-draft";
  if (assigneeUnreadable) return "answers-unverifiable";
  if (foreignOwners.length > 1) return "multiple-answerers";
  return null;
}

/** Pure: which cases to return to their answerer, and which to report. */
export function planAnswerRelink(entries: readonly DistributionEntry[], files: readonly EmployeeAnswerFile[]): RelinkPlan {
  const byCase = answersByCase(files);
  const unreadable = new Set(files.filter((f) => f.unreadableSegments?.length).map((f) => answerUserKey(f.username)));
  const plan: RelinkPlan = { relink: [], skipped: [] };
  for (const entry of entries) {
    const assignee = answerUserKey(entry.assignedTo);
    const answered = byCase.get(entry.xrayImageId) ?? [];
    const own = answered.find((a) => answerUserKey(a.owner) === assignee);
    const foreign = answered.filter((a) => answerUserKey(a.owner) !== assignee && a.item.status === "submitted");
    if (foreign.length === 0) continue;
    const foreignOwners = [...new Set(foreign.map((a) => a.owner))].sort();
    const reason = skipReason(entry, own, foreignOwners, unreadable.has(assignee));
    if (reason) {
      plan.skipped.push({ xrayImageId: entry.xrayImageId, currentAssignee: entry.assignedTo, answeredBy: foreignOwners, reason });
      continue;
    }
    plan.relink.push({
      xrayImageId: entry.xrayImageId,
      currentAssignee: entry.assignedTo,
      answeredBy: foreign[0]!.owner,
      submittedAt: foreign[0]!.item.submittedAt,
    });
  }
  return plan;
}

type MonthState = { plan: RelinkPlan; sampleRows: NonNullable<Awaited<ReturnType<typeof loadSampleMaster>>>["rows"] };

/** Fresh read of the month: the event log is the source of truth, never the current cache. */
async function readMonthState(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<MonthState | null> {
  const sample = await loadSampleMaster(directoryHandle, monthFolderName);
  if (!sample) return null;
  const log = await loadDistributionLog(directoryHandle, monthFolderName);
  const current = deriveCurrentDistribution(log, sample.rows);
  const files = await loadAllEmployeeFiles(directoryHandle, monthFolderName);
  return { plan: planAnswerRelink(current.entries, files), sampleRows: sample.rows };
}

/** Read-only preview for the admin surface. */
export async function scanAnswerRelink(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<RelinkPlan> {
  return (await readMonthState(directoryHandle, monthFolderName))?.plan ?? { relink: [], skipped: [] };
}

export type RelinkResult =
  | { ok: true; relinked: RelinkCandidate[]; skipped: RelinkSkip[] }
  | { ok: false; error: string };

/** Re-plan from a fresh read, then return every safe case to its answerer. */
export async function applyAnswerRelink(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  actor: string,
  actorRole = "admin"
): Promise<RelinkResult> {
  const L = getLabels();
  try {
    await ensureMonthWritable(directoryHandle, monthFolderName);
    const state = await readMonthState(directoryHandle, monthFolderName);
    if (!state) return { ok: false, error: L.answer_relink_no_sample };
    const { relink, skipped } = state.plan;
    if (relink.length === 0) return { ok: true, relinked: [], skipped };
    const events = relink.map((c) =>
      buildReassignEvent({
        xrayImageId: c.xrayImageId,
        assignedTo: c.currentAssignee,
        reassignedTo: c.answeredBy,
        eventBy: actor,
        notes: L.answer_relink_event_note.replace("{from}", c.currentAssignee).replace("{to}", c.answeredBy),
        sourceRequestId: `answer-relink:${c.xrayImageId}:${answerUserKey(c.answeredBy)}`,
      })
    );
    const appended = await appendDistributionEvents(directoryHandle, monthFolderName, events);
    if (!appended.ok) return { ok: false, error: appended.error };
    await refreshDistributionCacheAfterWrite(directoryHandle, monthFolderName, state.sampleRows);
    void appendWorkspaceAction(directoryHandle, {
      actor,
      actorRole,
      action: "distribution-row-changed",
      monthFolderName,
      target: relink.map((c) => c.xrayImageId).join(","),
      details: { kind: "answer-relink", cases: relink.length },
    });
    return { ok: true, relinked: relink, skipped };
  } catch (error) {
    if (error instanceof MonthClosedError) return { ok: false, error: L.msg_month_closed_write_blocked };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
