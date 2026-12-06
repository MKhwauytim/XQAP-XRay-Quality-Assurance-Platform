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
 *
 * An answer stranded under the case's OLD id is recovered (field report
 * 2026-12-06): a case moved from the exceptional cases into the index sample
 * gets its original id back (`ADHOC-{import}-X` → `X`), but an answer written
 * while it was exceptional stays filed under the namespaced id, so every view
 * shows the case as unanswered. Here, unlike the relink, the answer IS copied:
 * no distribution event can rename an answer's id. The copy goes into the
 * assignee's own chain under the current id, and the original stays where it
 * is. An answer only counts as stranded when its id is no longer a live case in
 * its own folder, so a case that is really in both places is never touched.
 * Reported, not recovered: more than one distinct copy, a copy by someone other
 * than the assignee, and a completed case with no answer anywhere.
 */

import { appendWorkspaceAction } from "../audit/actionLog";
import { loadAllEmployeeFiles, upsertItemAnswer } from "../answers/answerStorage";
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
import { liveSampleRows, loadSampleMaster, revertSampleReplacements } from "../sampling/sampleStorage";
import { adhocMonthFolder, originalXrayImageIdAnyImport } from "../adhocImport/adhocImportModel";
import { listAdhocStoreImportIds } from "../adhocImport/adhocImportStorage";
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

/** A case whose answer is filed under its old id, to copy under the current one. */
export type RecoverCandidate = {
  xrayImageId: string;
  /** Who holds the case and wrote the answer; the copy goes into their chain. */
  assignee: string;
  /** Where the stranded answer lives, and the id it is filed under. */
  sourceFolder: string;
  sourceId: string;
  submittedAt: string | null;
};

/** An answer whose id is not a live case in the folder it is stored in. */
export type StrayAnswer = { folder: string; owner: string; item: ItemAnswer };

export type RelinkSkipReason =
  | "stray-multiple-copies"
  | "stray-other-answerer"
  | "completed-no-answer"
  | "replacement-answered"
  | "replacement-not-pending"
  | "assignee-also-answered"
  | "assignee-has-draft"
  | "multiple-answerers"
  | "entry-replaced"
  | "entry-completed"
  | "answers-unverifiable";

export type RelinkSkip = { xrayImageId: string; currentAssignee: string; answeredBy: string[]; reason: RelinkSkipReason };

export type RelinkPlan = { relink: RelinkCandidate[]; restore: RestoreCandidate[]; recover: RecoverCandidate[]; skipped: RelinkSkip[] };

const EMPTY_PLAN: RelinkPlan = { relink: [], restore: [], recover: [], skipped: [] };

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

/** Submitted stray answers per ORIGINAL id, so `ADHOC-{import}-X` and `X` meet. */
export function straysByOriginalId(strays: readonly StrayAnswer[]): Map<string, StrayAnswer[]> {
  const byId = new Map<string, StrayAnswer[]>();
  for (const stray of strays) {
    if (stray.item.status !== "submitted") continue;
    const id = originalXrayImageIdAnyImport(stray.item.xrayImageId);
    byId.set(id, [...(byId.get(id) ?? []), stray]);
  }
  return byId;
}

export type StrandedPick =
  | { kind: "one"; source: StrayAnswer; owner: string }
  | { kind: "multiple"; owner: string }
  | { kind: "other"; owners: string[] }
  | { kind: "none" };

/**
 * Pure: the assignee's one stranded answer for this case among `strays` (same
 * original id, a different stored id). The same answer can sit in two places
 * (an ad-hoc store and the month it was merged into); one save time is one
 * answer.
 */
export function pickStrandedCopy(entry: DistributionEntry, strays: readonly StrayAnswer[]): StrandedPick {
  const candidates = strays.filter((s) => s.item.xrayImageId !== entry.xrayImageId);
  if (candidates.length === 0) return { kind: "none" };
  const assignee = answerUserKey(entry.assignedTo);
  const own = candidates.filter((s) => answerUserKey(s.owner) === assignee);
  if (own.length === 0) return { kind: "other", owners: [...new Set(candidates.map((s) => s.owner))].sort() };
  const distinct = new Set(own.map((s) => `${s.item.lastSavedAt}|${s.item.submittedAt}`));
  if (distinct.size > 1) return { kind: "multiple", owner: own[0]!.owner };
  return { kind: "one", source: own[0]!, owner: own[0]!.owner };
}

/** A case with no answer under its own id: recover its stranded answer, or report why not. */
function planRecover(entry: DistributionEntry, strays: readonly StrayAnswer[], ctx: PlanContext, plan: RelinkPlan): void {
  const skip = (reason: RelinkSkipReason, owners: string[]): void => {
    plan.skipped.push({ xrayImageId: entry.xrayImageId, currentAssignee: entry.assignedTo, answeredBy: owners, reason });
  };
  const picked = pickStrandedCopy(entry, strays);
  if (picked.kind === "none") {
    if (entry.status === "completed") skip("completed-no-answer", []);
    return;
  }
  if (picked.kind === "other") return skip("stray-other-answerer", picked.owners);
  if (ctx.unreadable.has(answerUserKey(entry.assignedTo))) return skip("answers-unverifiable", [picked.owner]);
  if (picked.kind === "multiple") return skip("stray-multiple-copies", [picked.owner]);
  const source = picked.source;
  plan.recover.push({
    xrayImageId: entry.xrayImageId,
    assignee: entry.assignedTo,
    sourceFolder: source.folder,
    sourceId: source.item.xrayImageId,
    submittedAt: source.item.submittedAt,
  });
}

/** Pure: which cases to return to their answerer, restore, or recover, and which to report. */
export function planAnswerRelink(
  entries: readonly DistributionEntry[],
  files: readonly EmployeeAnswerFile[],
  strays: readonly StrayAnswer[] = []
): RelinkPlan {
  const ctx: PlanContext = {
    byCase: answersByCase(files),
    unreadable: new Set(files.filter((f) => f.unreadableSegments?.length).map((f) => answerUserKey(f.username))),
    entriesById: new Map(entries.map((e) => [e.xrayImageId, e])),
  };
  const { byCase, unreadable } = ctx;
  const strayIndex = straysByOriginalId(strays);
  const plan: RelinkPlan = { relink: [], restore: [], recover: [], skipped: [] };
  for (const entry of entries) {
    const assignee = answerUserKey(entry.assignedTo);
    const answered = byCase.get(entry.xrayImageId) ?? [];
    if (answered.length === 0 && entry.status !== "replaced") {
      planRecover(entry, strayIndex.get(originalXrayImageIdAnyImport(entry.xrayImageId)) ?? [], ctx, plan);
      continue;
    }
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

type MonthState = {
  plan: RelinkPlan;
  sampleRows: NonNullable<Awaited<ReturnType<typeof loadSampleMaster>>>["rows"];
  strays: StrayAnswer[];
};

/** Answers in `files` whose id is not one of `liveIds`. */
export function straysIn(folder: string, files: readonly EmployeeAnswerFile[], liveIds: ReadonlySet<string>): StrayAnswer[] {
  return files.flatMap((file) =>
    file.items
      .filter((item) => !liveIds.has(item.xrayImageId))
      .map((item) => ({ folder, owner: item.answeredBy || file.username, item }))
  );
}

/** Stray answers in every ad-hoc store: one sample read and one answer scan per store. */
export async function adhocStoreStrays(directoryHandle: DirectoryHandleLike): Promise<StrayAnswer[]> {
  const out: StrayAnswer[] = [];
  for (const importId of await listAdhocStoreImportIds(directoryHandle)) {
    const folder = adhocMonthFolder(importId);
    const live = new Set(liveSampleRows(await loadSampleMaster(directoryHandle, folder)).map((r) => r.xrayImageId));
    out.push(...straysIn(folder, await loadAllEmployeeFiles(directoryHandle, folder), live));
  }
  return out;
}

/** Fresh read of the month: the event log is the source of truth, never the current cache. */
async function readMonthState(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<MonthState | null> {
  const sample = await loadSampleMaster(directoryHandle, monthFolderName);
  if (!sample) return null;
  const log = await loadDistributionLog(directoryHandle, monthFolderName);
  const current = deriveCurrentDistribution(log, sample.rows);
  const files = await loadAllEmployeeFiles(directoryHandle, monthFolderName);
  const live = new Set(current.entries.filter((e) => e.status !== "replaced").map((e) => e.xrayImageId));
  const strays = [...straysIn(monthFolderName, files, live), ...(await adhocStoreStrays(directoryHandle))];
  return { plan: planAnswerRelink(current.entries, files, strays), sampleRows: sample.rows, strays };
}

/** Copy each stranded answer under its case's current id, into the assignee's own chain. */
async function writeRecovered(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  recover: readonly RecoverCandidate[],
  strays: readonly StrayAnswer[]
): Promise<string | null> {
  for (const c of recover) {
    const source = strays.find((s) => s.folder === c.sourceFolder && s.item.xrayImageId === c.sourceId)!;
    const written = await upsertItemAnswer(directoryHandle, monthFolderName, c.assignee, {
      ...source.item,
      xrayImageId: c.xrayImageId,
      answeredBy: c.assignee,
    });
    if (!written.ok) return written.error;
  }
  return null;
}

/** Read-only preview for the admin surface. */
export async function scanAnswerRelink(directoryHandle: DirectoryHandleLike, monthFolderName: string): Promise<RelinkPlan> {
  return (await readMonthState(directoryHandle, monthFolderName))?.plan ?? EMPTY_PLAN;
}

export type RelinkResult =
  | { ok: true; relinked: RelinkCandidate[]; restored: RestoreCandidate[]; recovered: RecoverCandidate[]; skipped: RelinkSkip[] }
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
    const { relink, restore, recover, skipped } = state.plan;
    if (recover.length > 0) {
      // Answers before events: a copy is idempotent (a rerun finds the answer
      // under the current id and plans nothing for that case).
      const failed = await writeRecovered(directoryHandle, monthFolderName, recover, state.strays);
      if (failed) return { ok: false, error: failed };
    }
    if (relink.length === 0 && restore.length === 0) {
      if (recover.length > 0) recordRepair(directoryHandle, monthFolderName, actor, actorRole, state.plan);
      return { ok: true, relinked: [], restored: [], recovered: recover, skipped };
    }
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
    recordRepair(directoryHandle, monthFolderName, actor, actorRole, state.plan);
    return { ok: true, relinked: relink, restored: restore, recovered: recover, skipped };
  } catch (error) {
    if (error instanceof MonthClosedError) return { ok: false, error: L.msg_month_closed_write_blocked };
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function recordRepair(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  actor: string,
  actorRole: string,
  plan: RelinkPlan
): void {
  void appendWorkspaceAction(directoryHandle, {
    actor,
    actorRole,
    action: "distribution-row-changed",
    monthFolderName,
    target: [...plan.relink, ...plan.restore, ...plan.recover].map((c) => c.xrayImageId).join(","),
    details: { kind: "answer-relink", cases: plan.relink.length, restored: plan.restore.length, recovered: plan.recover.length },
  });
}
