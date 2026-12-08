/**
 * Bulk "إعادة فتح كل المعلقة" for the معلقة (pending / no-image) queue — see
 * `data/population/pendingCorrections.ts` for the full export/import/reopen
 * design.
 *
 * Deliberately recomputes "is this item still معلقة right now" from the
 * CALLER-SUPPLIED, freshly-loaded `entries`/`answersMap`/`template` rather
 * than trusting any earlier snapshot or a stale selection: this action is
 * explicit and separate from the corrections import (an import that fixes
 * data must never silently reopen items the reviewer wasn't ready to have
 * reopened), and by the time the user clicks "reopen all" the queue may have
 * moved (someone else already reopened/completed/reassigned a row).
 */

import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { DistributionEntry } from "../distribution/distributionTypes";
import type { TemplateSchema } from "../templates/templateTypes";
import { reopenSubmittedAnswersBatch, type BatchReopenProgress } from "./reopenAnswersBatch";
import { logError } from "../storage/errorLogger";
import { isPendingReferralEntry } from "../population/pendingCorrections";
import { appendWorkspaceAction } from "../audit/actionLog";
import type { ItemAnswer } from "./answerTypes";

export type BulkReopenOutcome = {
  xrayImageId: string;
} & ({ ok: true } | { ok: false; error: string });

export type BulkReopenResult = {
  attempted: number;
  succeeded: number;
  failed: BulkReopenOutcome[];
};

export async function bulkReopenPendingItems(params: {
  directoryHandle: DirectoryHandleLike;
  monthFolderName: string;
  entries: readonly DistributionEntry[];
  answersMap: ReadonlyMap<string, ItemAnswer>;
  template: TemplateSchema | null;
  /** Optional: every template actually referenced by a loaded answer — see
   *  `isPendingReferralEntry`'s own doc comment for why this matters. */
  templatesById?: ReadonlyMap<string, TemplateSchema>;
  /** The folder each case's answer lives in. An exceptional (ad-hoc) case
   *  lives in its own store, not `monthFolderName`; sending it to the month
   *  made every such case fail with "no saved answer" on every run. */
  folderForEntry?: (entry: DistributionEntry) => string;
  reopenedBy: string;
  reopenedByRole: string;
  reason: string;
  onProgress?: (progress: BatchReopenProgress) => void;
}): Promise<BulkReopenResult> {
  const {
    directoryHandle, monthFolderName, entries, answersMap, template, templatesById, folderForEntry,
    reopenedBy, reopenedByRole, reason, onProgress,
  } = params;

  const pending = entries.filter((entry) => isPendingReferralEntry(entry, answersMap, template, templatesById));
  // One batched run (`reopenSubmittedAnswersBatch`): each folder's shared state
  // is read once and each employee's answers flip in one append, instead of a
  // full reopen per case (1-2 hours for ~1,000 cases, field report 2026-12-08).
  const result = await reopenSubmittedAnswersBatch({
    directoryHandle,
    cases: pending.map((entry) => ({
      monthFolderName: folderForEntry ? folderForEntry(entry) : monthFolderName,
      employeeUsername: entry.assignedTo,
      xrayImageId: entry.xrayImageId,
    })),
    reopenedBy,
    reopenedByRole,
    reason,
    onProgress,
  });
  if (pending.length > 0) {
    await appendWorkspaceAction(directoryHandle, {
      actor: reopenedBy,
      actorRole: reopenedByRole,
      action: "pending-bulk-reopened",
      monthFolderName,
      details: { attempted: pending.length, reopened: result.reopened.length, failed: result.failed.length },
    });
  }
  for (const failure of result.failed) {
    logError("pendingBulkReopen:case-failed", new Error(failure.error), { action: failure.xrayImageId });
  }
  const failed: BulkReopenOutcome[] = result.failed.map((f) => ({ xrayImageId: f.xrayImageId, ok: false, error: f.error }));
  return {
    attempted: pending.length,
    succeeded: pending.length - new Set(result.failed.map((f) => f.xrayImageId)).size,
    failed,
  };
}
