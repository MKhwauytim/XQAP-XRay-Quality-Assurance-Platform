/**
 * Batched counterpart of `reopenSubmittedAnswer`, for the bulk reopen buttons.
 *
 * Bulk reopen used to call `reopenSubmittedAnswer` once per case. Each call
 * re-read the employee's whole answer state, the multi-MB sample and
 * distribution files, every employee's request file and every decision file,
 * and wrote two audit entries — 30-40 share round trips per case, so ~1,000
 * cases took 1-2 hours (field report 2026-12-08). Here each folder's shared
 * state is read once and each employee's answers are flipped in one append.
 *
 * Same rules as the single reopen, and safe to re-run after an interruption:
 * - only a `submitted` answer is flipped (`reopenItemAnswers`);
 * - a case whose distribution entry is `completed` gets a `reopened` event,
 *   replay-guarded by `reopen-{id}-{previousSubmittedAt}`. That includes an
 *   answer an earlier, interrupted run already flipped while the event was
 *   never written, so a re-run finishes the half-done case instead of
 *   skipping it;
 * - a pending reopen request for a reopened case is recorded as approved.
 *
 * Every failure is returned per case, never swallowed.
 */

import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { ensureMonthWritable } from "../population/monthLock";
import { logError } from "../storage/errorLogger";
import { thrownErrorText, userFacingErrorText } from "../storage/writeErrorText";
import { loadEmployeeAnswers, reopenItemAnswers } from "./answerStorage";
import {
  appendDistributionEvents,
  loadDistributionLog,
  loadOrDeriveDistributionCurrent,
  refreshDistributionCacheAfterWrite,
} from "../distribution/distributionStorage";
import { buildReopenedEvent } from "../distribution/distributionLog";
import type { DistributionEvent } from "../distribution/distributionTypes";
import { loadSampleMaster } from "../sampling/sampleStorage";
import { appendWorkspaceAction } from "../audit/actionLog";
import { loadReopenLog, updateReopenStatus } from "../referral/referralStorage";

export type BatchReopenCase = { monthFolderName: string; employeeUsername: string; xrayImageId: string };

export type BatchReopenResult = {
  /** Answers flipped back to draft by this run. */
  reopened: string[];
  /** Already not submitted: nothing to flip (their distribution state is still completed if it lagged). */
  alreadyOpen: string[];
  failed: { xrayImageId: string; error: string }[];
};

export type BatchReopenProgress = { done: number; total: number };

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

/** The `submittedAt` a draft had before its last reopen: keys the replay guard for a half-done case. */
async function lastReopenedSubmittedAt(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  employeeUsername: string,
  xrayImageIds: readonly string[]
): Promise<Map<string, string | null>> {
  const wanted = new Set(xrayImageIds);
  const file = await loadEmployeeAnswers(directoryHandle, monthFolderName, employeeUsername);
  const out = new Map<string, string | null>();
  for (const item of file.items) {
    if (!wanted.has(item.xrayImageId)) continue;
    const last = [...(item.history ?? [])].reverse().find((h) => h.action === "reopened");
    if (last) out.set(item.xrayImageId, last.previousSubmittedAt ?? null);
  }
  return out;
}

type FolderRun = {
  directoryHandle: DirectoryHandleLike;
  monthFolderName: string;
  cases: BatchReopenCase[];
  reopenedBy: string;
  reopenedByRole: string;
  reason: string;
  result: BatchReopenResult;
  advance: (count: number) => void;
};

/** Step 1: flip every employee's answers, one append each. Returns id → previousSubmittedAt per employee. */
async function flipAnswers(run: FolderRun): Promise<Map<string, { employee: string; previousSubmittedAt: string | null }>> {
  const { directoryHandle, monthFolderName, reopenedBy, reason, result } = run;
  const flipped = new Map<string, { employee: string; previousSubmittedAt: string | null }>();
  for (const [employee, cases] of groupBy(run.cases, (c) => c.employeeUsername)) {
    const ids = cases.map((c) => c.xrayImageId);
    try {
      const outcome = await reopenItemAnswers(directoryHandle, monthFolderName, employee, ids, reopenedBy, reason);
      if (!outcome.ok) {
        for (const id of ids) result.failed.push({ xrayImageId: id, error: outcome.error });
        continue;
      }
      for (const r of outcome.reopened) {
        flipped.set(r.xrayImageId, { employee, previousSubmittedAt: r.previousSubmittedAt });
        result.reopened.push(r.xrayImageId);
      }
      if (outcome.skipped.length > 0) {
        result.alreadyOpen.push(...outcome.skipped);
        const prior = await lastReopenedSubmittedAt(directoryHandle, monthFolderName, employee, outcome.skipped);
        for (const [id, previousSubmittedAt] of prior) flipped.set(id, { employee, previousSubmittedAt });
      }
    } catch (error) {
      logError("reopenAnswersBatch:flip", error, { action: employee });
      const text = thrownErrorText(error, "reopenAnswersBatch");
      for (const id of ids) result.failed.push({ xrayImageId: id, error: text });
    } finally {
      run.advance(ids.length);
    }
  }
  return flipped;
}

/** Step 2: one batched `reopened` event append for every flipped case still `completed`. */
async function returnCompletedToPending(
  run: FolderRun,
  flipped: Map<string, { employee: string; previousSubmittedAt: string | null }>
): Promise<void> {
  if (flipped.size === 0) return;
  const { directoryHandle, monthFolderName, reopenedBy, reason, result } = run;
  const sample = await loadSampleMaster(directoryHandle, monthFolderName);
  // No drawn sample means no distribution entry can be `completed`.
  if (!sample || sample.rows.length === 0) return;
  const current = await loadOrDeriveDistributionCurrent(directoryHandle, monthFolderName, sample.rows);
  // A failed read must not pass as "nothing completed": the single reopen did
  // exactly that and left drafts behind cases still counted as completed.
  if (!current) throw new Error("تعذر قراءة حالة التوزيع لهذا الشهر.");
  const log = await loadDistributionLog(directoryHandle, monthFolderName);
  const applied = new Set(log.events.map((e) => e.sourceRequestId).filter(Boolean));
  const events: DistributionEvent[] = [];
  for (const entry of current.entries) {
    const hit = flipped.get(entry.xrayImageId);
    if (!hit || entry.status !== "completed") continue;
    const sourceRequestId = `reopen-${entry.xrayImageId}-${hit.previousSubmittedAt ?? "unknown"}`;
    if (applied.has(sourceRequestId)) continue;
    events.push(buildReopenedEvent({
      xrayImageId: entry.xrayImageId, assignedTo: entry.assignedTo, eventBy: reopenedBy, notes: reason, sourceRequestId,
    }));
  }
  if (events.length === 0) return;
  const appended = await appendDistributionEvents(directoryHandle, monthFolderName, events);
  if (!appended.ok) {
    const text = userFacingErrorText(appended.error, "reopenAnswersBatch:append-events");
    for (const event of events) result.failed.push({ xrayImageId: event.xrayImageId, error: text });
    return;
  }
  await refreshDistributionCacheAfterWrite(directoryHandle, monthFolderName, sample.rows);
}

/** Step 3: a pending reopen request for a case that is now open is settled. Best-effort, logged. */
async function settlePendingRequests(run: FolderRun, openIds: ReadonlySet<string>): Promise<void> {
  const { directoryHandle, monthFolderName, reopenedBy } = run;
  try {
    const log = await loadReopenLog(directoryHandle, monthFolderName);
    for (const request of log.requests) {
      if (request.status !== "pending" || !openIds.has(`${request.employeeUsername}::${request.xrayImageId}`)) continue;
      const updated = await updateReopenStatus(directoryHandle, monthFolderName, request.requestId, {
        status: "approved",
        reviewedBy: reopenedBy,
        reviewedAt: new Date().toISOString(),
        reviewNotes: "تمت الموافقة تلقائيًا — تم فتح الحالة مباشرة من قبل المشرف قبل مراجعة الطلب.",
      });
      if (!updated.ok) logError("reopenAnswersBatch:settle-request", new Error(updated.error));
    }
  } catch (error) {
    logError("reopenAnswersBatch:settle-request", error);
  }
}

async function runFolder(run: FolderRun): Promise<void> {
  const { directoryHandle, monthFolderName, cases, result } = run;
  try {
    await ensureMonthWritable(directoryHandle, monthFolderName);
  } catch (error) {
    const text = thrownErrorText(error, "reopenAnswersBatch");
    for (const c of cases) result.failed.push({ xrayImageId: c.xrayImageId, error: text });
    run.advance(cases.length);
    return;
  }
  const flipped = await flipAnswers(run);
  try {
    await returnCompletedToPending(run, flipped);
  } catch (error) {
    logError("reopenAnswersBatch:distribution", error, { action: monthFolderName });
    const text = thrownErrorText(error, "reopenAnswersBatch");
    for (const id of flipped.keys()) result.failed.push({ xrayImageId: id, error: text });
  }
  const openKeys = new Set([...flipped].map(([id, hit]) => `${hit.employee}::${id}`));
  await settlePendingRequests(run, openKeys);
  const ids = new Set(cases.map((c) => c.xrayImageId));
  void appendWorkspaceAction(directoryHandle, {
    actor: run.reopenedBy,
    actorRole: run.reopenedByRole,
    action: "answer-reopened",
    monthFolderName,
    details: {
      kind: "bulk",
      reason: run.reason,
      requested: cases.length,
      reopened: result.reopened.filter((id) => ids.has(id)).length,
      failed: result.failed.filter((f) => ids.has(f.xrayImageId)).length,
    },
  });
}

export async function reopenSubmittedAnswersBatch(params: {
  directoryHandle: DirectoryHandleLike;
  cases: readonly BatchReopenCase[];
  reopenedBy: string;
  reopenedByRole: string;
  reason: string;
  onProgress?: (progress: BatchReopenProgress) => void;
}): Promise<BatchReopenResult> {
  const { directoryHandle, cases, reopenedBy, reopenedByRole, reason, onProgress } = params;
  const result: BatchReopenResult = { reopened: [], alreadyOpen: [], failed: [] };
  let done = 0;
  const advance = (count: number): void => {
    done += count;
    onProgress?.({ done, total: cases.length });
  };
  for (const [monthFolderName, folderCases] of groupBy(cases, (c) => c.monthFolderName)) {
    await runFolder({ directoryHandle, monthFolderName, cases: folderCases, reopenedBy, reopenedByRole, reason, result, advance });
  }
  return result;
}
