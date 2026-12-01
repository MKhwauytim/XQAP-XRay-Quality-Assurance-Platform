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
 * A case RETIRED by a replacement approved after its assignee answered it is
 * restored instead (v163.0): the original comes back to that assignee as
 * pending, so the answer shows again, and its replacement is withdrawn — but
 * only while nobody has answered or started the replacement.
 *
 * Cases it cannot decide safely are reported, never touched:
 *  - the current assignee answered (or started) it too;
 *  - more than one other employee answered it;
 *  - the case was replaced (`replaced` is terminal in the fold) or closed;
 *  - the current assignee's answers could not all be read;
 *  - (restore) the replacement was answered or started, or is no longer pending.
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
import { buildReassignEvent, buildReplacementRevertEvents, deriveCurrentDistribution } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { MonthClosedError, ensureMonthWritable } from "../population/monthLock";
import { loadSampleMaster, revertSampleReplacements } from "../sampling/sampleStorage";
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

/** A replaced case its assignee had already answered, to bring back (v163.0). */
export type RestoreCandidate = {
  xrayImageId: string;
  /** Who answered it, and keeps it. */
  assignee: string;
  /** The replacement that is withdrawn in its place. */
  replacementId: string;
};

export type RelinkSkipReason =
  | "replacement-answered"
  | "replacement-not-pending"
  | "assignee-also-answered"
  | "assignee-has-draft"
  | "multiple-answerers"
  | "entry-replaced"
  | "entry-completed"
  | "answers-unverifiable";

export type RelinkSkip = { xrayImageId: string; currentAssignee: string; answeredBy: string[]; reason: RelinkSkipReason };

export type RelinkPlan = { relink: RelinkCandidate[]; restore: RestoreCandidate[]; skipped: RelinkSkip[] };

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

type PlanContext = {
  byCase: Map<string, Answered[]>;
  unreadable: Set<string>;
  entriesById: Map<string, DistributionEntry>;
};

/** Why a replaced case's replacement may not be withdrawn, or null when it may. */
function restoreBlockedReason(entry: DistributionEntry, ctx: PlanContext): RelinkSkipReason | null {
  const replacement = entry.replacedById ? ctx.entriesById.get(entry.replacedById) : undefined;
  if (!replacement || replacement.status !== "pending") return "replacement-not-pending";
  if ((ctx.byCase.get(replacement.xrayImageId) ?? []).length > 0) return "replacement-answered";
  if (ctx.unreadable.has(answerUserKey(replacement.assignedTo))) return "answers-unverifiable";
  return null;
}

/** A replaced case answered by its own assignee: restore it, or report why not. */
function planRestore(entry: DistributionEntry, own: Answered, ctx: PlanContext, plan: RelinkPlan): void {
  const reason = restoreBlockedReason(entry, ctx);
  if (reason) {
    plan.skipped.push({ xrayImageId: entry.xrayImageId, currentAssignee: entry.assignedTo, answeredBy: [own.owner], reason });
    return;
  }
  plan.restore.push({ xrayImageId: entry.xrayImageId, assignee: entry.assignedTo, replacementId: entry.replacedById! });
}

/** Pure: which cases to return to their answerer, which to restore, and which to report. */
export function planAnswerRelink(entries: readonly DistributionEntry[], files: readonly EmployeeAnswerFile[]): RelinkPlan {
  const ctx: PlanContext = {
    byCase: answersByCase(files),
    unreadable: new Set(files.filter((f) => f.unreadableSegments?.length).map((f) => answerUserKey(f.username))),
    entriesById: new Map(entries.map((e) => [e.xrayImageId, e])),
  };
  const { byCase, unreadable } = ctx;
  const plan: RelinkPlan = { relink: [], restore: [], skipped: [] };
  for (const entry of entries) {
    const assignee = answerUserKey(entry.assignedTo);
    const answered = byCase.get(entry.xrayImageId) ?? [];
    const own = answered.find((a) => answerUserKey(a.owner) === assignee);
    if (entry.status === "replaced" && own?.item.status === "submitted") {
      planRestore(entry, own, ctx, plan);
      continue;
    }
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
  return (await readMonthState(directoryHandle, monthFolderName))?.plan ?? { relink: [], restore: [], skipped: [] };
}

export type RelinkResult =
  | { ok: true; relinked: RelinkCandidate[]; restored: RestoreCandidate[]; skipped: RelinkSkip[] }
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
    const { relink, restore, skipped } = state.plan;
    if (relink.length === 0 && restore.length === 0) return { ok: true, relinked: [], restored: [], skipped };
    // Sample first, events second — executeReplacement's order. Both halves are
    // idempotent, so a failed event append is resumed by simply running again.
    if (restore.length > 0) {
      const swapped = await revertSampleReplacements(
        directoryHandle, monthFolderName, restore.map((c) => ({ originalId: c.xrayImageId, replacementId: c.replacementId }))
      );
      if (!swapped.ok) return { ok: false, error: swapped.error };
    }
    const relinkEvents = relink.map((c) =>
      buildReassignEvent({
        xrayImageId: c.xrayImageId,
        assignedTo: c.currentAssignee,
        reassignedTo: c.answeredBy,
        eventBy: actor,
        notes: L.answer_relink_event_note.replace("{from}", c.currentAssignee).replace("{to}", c.answeredBy),
        sourceRequestId: `answer-relink:${c.xrayImageId}:${answerUserKey(c.answeredBy)}`,
      })
    );
    const restoreEvents = restore.flatMap((c) =>
      buildReplacementRevertEvents({
        originalId: c.xrayImageId,
        replacementId: c.replacementId,
        assignedTo: c.assignee,
        eventBy: actor,
        notes: L.answer_restore_event_note.replace("{case}", c.xrayImageId).replace("{replacement}", c.replacementId),
      })
    );
    const appended = await appendDistributionEvents(directoryHandle, monthFolderName, [...relinkEvents, ...restoreEvents]);
    if (!appended.ok) return { ok: false, error: appended.error };
    await refreshDistributionCacheAfterWrite(directoryHandle, monthFolderName, state.sampleRows);
    void appendWorkspaceAction(directoryHandle, {
      actor,
      actorRole,
      action: "distribution-row-changed",
      monthFolderName,
      target: [...relink, ...restore].map((c) => c.xrayImageId).join(","),
      details: { kind: "answer-relink", cases: relink.length, restored: restore.length },
    });
    return { ok: true, relinked: relink, restored: restore, skipped };
  } catch (error) {
    if (error instanceof MonthClosedError) return { ok: false, error: L.msg_month_closed_write_blocked };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
