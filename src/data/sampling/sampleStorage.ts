import type { PreparedPopulationRow } from "../population/populationTypes";
import { compareStageKeys, getStageKey, STAGE_LABELS_AR } from "../population/stageHelpers";
import type { StageAliasMappings } from "../population/stageHelpers";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { readEnvelopeRevision, readOptionalJson, safeWriteJson } from "../storage/safeWrite";
import { casLoop } from "../storage/casLoop";
import { codedMessage, logCodedError, resolveErrorCode } from "../storage/errorCodes";
import { ensureMonthWritable } from "../population/monthLock";
import { getPopulationMonthDir, getSampleMainDir, LEGACY_MONTH_SUBFOLDERS } from "../workspace/workspacePaths";
import type { PortAllocation, SampleApproval, SampleMasterData, StageAllocation } from "./sampleTypes";

/** Exported for the selective-restore catalog (`backup/restoreScope.ts`). */
export const SAMPLE_MASTER_FILE = "sample.master.json";
const SAMPLE_FILE = SAMPLE_MASTER_FILE;

async function getSampleDir(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  create = true
): Promise<DirectoryHandleLike> {
  return getSampleMainDir(directoryHandle, monthFolderName, create);
}

async function getLegacySampleDir(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<DirectoryHandleLike> {
  const monthDir = await getPopulationMonthDir(directoryHandle, monthFolderName, false);
  return monthDir.getDirectoryHandle(LEGACY_MONTH_SUBFOLDERS.sample, { create: false });
}

export async function saveSampleMaster(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  data: SampleMasterData
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Month lock gate — rejects with MonthClosedError when the month is closed.
  await ensureMonthWritable(directoryHandle, monthFolderName);
  try {
    const sampleDir = await getSampleDir(directoryHandle, monthFolderName);
    await safeWriteJson(sampleDir, SAMPLE_FILE, data);
    return { ok: true };
  } catch (err) {
    // Was: hard-coded XQ-SMP-007 with no `resolveErrorCode`, then the raw
    // English `.message` returned — so the specific cause was never even
    // computed, and the UI embedded untranslated Chromium text in an Arabic
    // sentence.
    const code = resolveErrorCode(err) ?? "XQ-SMP-007";
    logCodedError("sampling:save-sample-master", code, err);
    return { ok: false, error: codedMessage(code) };
  }
}

/** Envelope revision of `sample.master.json` for report-to-revision linkage (B2). */
export async function loadSampleMasterRevision(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<number | null> {
  try {
    const sampleDir = await getSampleDir(directoryHandle, monthFolderName, false);
    const rev = await readEnvelopeRevision(sampleDir, SAMPLE_FILE);
    if (rev !== null) return rev;
  } catch { /* fall through to legacy layout */ }
  try {
    const legacyDir = await getLegacySampleDir(directoryHandle, monthFolderName);
    return await readEnvelopeRevision(legacyDir, SAMPLE_FILE);
  } catch {
    return null;
  }
}

/**
 * The drawn sample for this month, or `null` when no sample exists.
 *
 * **`null` means "no sample was ever drawn" and nothing else.** It THROWS when
 * `sample.master.json` is there but could not be read. Two callers turn this
 * value into a safety verdict — `saveMonthRunLocked`'s TOCTOU overwrite guard
 * and the Population tab's pre-save check — and both read `null` as "safe to
 * overwrite the population". Answering `null` for a file we merely failed to
 * read told them a sample they would orphan does not exist. Every other caller
 * folds `null` into an empty row set, which is equally wrong to invent.
 */
export async function loadSampleMaster(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string
): Promise<SampleMasterData | null> {
  const read = await readOptionalJson<SampleMasterData>(
    `sampling:${monthFolderName}/${SAMPLE_FILE}`,
    [
      {
        directory: () => getSampleDir(directoryHandle, monthFolderName, false),
        fileName: SAMPLE_FILE,
      },
      {
        directory: () => getLegacySampleDir(directoryHandle, monthFolderName),
        fileName: SAMPLE_FILE,
      },
    ]
  );
  return read.kind === "found" ? read.value : null;
}

function isCertScanRow(row: PreparedPopulationRow): boolean {
  return row.certScanStatus === "Certscan";
}

const clamp0 = (n: number): number => (n > 0 ? n : 0);

/**
 * Move a port's drawn counters by `delta` (+1 when a row joins the sample, -1
 * when a replacement retires one). A `-1` against a port with no allocation row
 * is a no-op rather than a negative count: every drawn row's port exists in
 * `portAllocations`, so that can only happen on a hand-built or damaged file.
 */
function adjustPortAllocations(
  allocations: PortAllocation[],
  row: PreparedPopulationRow,
  delta: 1 | -1
): PortAllocation[] {
  const isCertScan = isCertScanRow(row);
  const portName = row.portName ?? "غير محدد";
  const existing = allocations.find((item) => item.portName === portName);

  if (!existing) {
    if (delta < 0) return allocations;
    return [
      ...allocations,
      {
        portName,
        populationSize: 0,
        certScanCount: 0,
        nonCertScanCount: 0,
        allocatedQuota: 0,
        certScanQuota: 0,
        nonCertScanQuota: 0,
        actualCertScanDrawn: isCertScan ? 1 : 0,
        actualNonCertScanDrawn: isCertScan ? 0 : 1,
        actualTotalDrawn: 1,
      },
    ];
  }

  return allocations.map((item) =>
    item.portName === portName
      ? {
          ...item,
          actualCertScanDrawn: clamp0(
            item.actualCertScanDrawn + (isCertScan ? delta : 0)
          ),
          actualNonCertScanDrawn: clamp0(
            item.actualNonCertScanDrawn + (isCertScan ? 0 : delta)
          ),
          actualTotalDrawn: clamp0(item.actualTotalDrawn + delta),
        }
      : item
  );
}

/** Stage counterpart of {@link adjustPortAllocations}. Rows whose stage does not
 *  resolve under the month's mappings are skipped in BOTH directions, so an
 *  unmapped stage never gains a phantom bucket and never goes negative. */
function adjustStageAllocations(
  allocations: StageAllocation[],
  row: PreparedPopulationRow,
  delta: 1 | -1,
  stageMappings?: Partial<StageAliasMappings>
): StageAllocation[] {
  const stageKey = getStageKey(row.stage, stageMappings);
  if (stageKey === "unknown") {
    return allocations;
  }
  const isCertScan = isCertScanRow(row);
  const existing = allocations.find((item) => item.stageKey === stageKey);

  if (!existing) {
    if (delta < 0) return allocations;
    // C1: the label comes from the key (never the raw row text) and the new
    // bucket takes its canonical first→fourth position, exactly like the
    // allocations the draw itself writes.
    return [
      ...allocations,
      {
        stageKey,
        stageLabel: STAGE_LABELS_AR[stageKey],
        populationSize: 0,
        targetQuota: 0,
        actualDrawn: 1,
        certScanDrawn: isCertScan ? 1 : 0,
        nonCertScanDrawn: isCertScan ? 0 : 1,
      },
    ].sort((left, right) => compareStageKeys(left.stageKey, right.stageKey));
  }

  return allocations.map((item) =>
    item.stageKey === stageKey
      ? {
          ...item,
          actualDrawn: clamp0(item.actualDrawn + delta),
          certScanDrawn: clamp0(item.certScanDrawn + (isCertScan ? delta : 0)),
          nonCertScanDrawn: clamp0(
            item.nonCertScanDrawn + (isCertScan ? 0 : delta)
          ),
        }
      : item
  );
}

/**
 * Record a four-eyes sample-release approval on the sample master (A3), using a
 * CAS retry loop so a concurrent row append/approval on another machine cannot
 * clobber it. Idempotent by outcome: once an approval exists it is preserved
 * (first approval wins) and the call returns ok without overwriting.
 *
 * Data-layer only — this does NOT enforce that the approver differs from
 * `drawnBy` or holds a sufficient role; Wave B gates the UI on those rules.
 */
export async function approveSampleMaster(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  approval: SampleApproval
): Promise<{ ok: true; data: SampleMasterData } | { ok: false; error: string }> {
  // Month lock gate — before the CAS loop so a closed month rejects loudly.
  await ensureMonthWritable(directoryHandle, monthFolderName);
  return casLoop<{ ok: true; data: SampleMasterData } | { ok: false; error: string }>(
    async (writeToken) => {
      const current = await loadSampleMaster(directoryHandle, monthFolderName);
      if (!current) {
        return { done: true, result: { ok: false as const, error: codedMessage("XQ-SMP-006") } };
      }
      // First approval wins — never overwrite an existing release record.
      if (current.approval) {
        return { done: true, result: { ok: true as const, data: current } };
      }
      const nextRevision = (current.revision ?? 0) + 1;
      const updated: SampleMasterData = {
        ...current,
        approval,
        revision: nextRevision,
        _writeToken: writeToken,
      };
      const writeResult = await saveSampleMaster(directoryHandle, monthFolderName, updated);
      if (!writeResult.ok) {
        // Transient write error — let the CAS loop retry rather than aborting permanently.
        return { done: false };
      }
      const verify = await loadSampleMaster(directoryHandle, monthFolderName);
      if (verify?.revision === nextRevision && verify._writeToken === writeToken) {
        return {
          done: true,
          result: { ok: true as const, data: updated },
          verify: async () => {
            const recheck = await loadSampleMaster(directoryHandle, monthFolderName);
            return recheck?.revision === nextRevision && recheck._writeToken === writeToken;
          },
        };
      }
      return { done: false };
    },
    { context: "sampling:approval", conflictError: "تعارض في الكتابة: لم يتمكن النظام من تسجيل اعتماد العينة بعد عدة محاولات." }
  );
}

/**
 * Idempotently append a replacement row to the sample master using a CAS retry
 * loop, retiring the row it replaces.
 *
 * When `replacesXrayImageId` names a row already in the sample, the append is a
 * SUBSTITUTION: the dead id is recorded in `replacedRowIds` and every drawn
 * counter (`totalActual`, the CertScan split, port and stage allocations) moves
 * the new row in and the dead row out, so the sample keeps the size it was
 * drawn at. Without it the append is a plain enlargement — which is what every
 * replacement used to do, inflating `totalActual` by one per replacement
 * forever and giving the executive deck a phantom "remaining images" backlog
 * exactly the size of the replacement count (P1-A).
 *
 * The dead row stays in `rows`: it is the audit trail and the dedup set that
 * stops a known-dead image being re-drawn as somebody else's replacement.
 */
/**
 * The sample rows that are actually LIVE — `rows` minus everything retired by a
 * replacement.
 *
 * `sample.rows` is deliberately append-only: a replaced row stays in the array
 * as the audit trail and as the dedup set that stops the same row being drawn
 * again. `replacedRowIds` records which of them are retired, and `totalActual`
 * is already computed as `rows.length - replacedRowIds.length`.
 *
 * The gap this closes: `replacedRowIds` had exactly ONE reader — `appendSampleRow`
 * itself. Every other consumer read `sample.rows` whole, so after N replacements
 * they each carried N rows too many while `totalActual` did not. In the
 * executive deck that lands on both sides of a ratio: `selectedInSample` was
 * true for retired rows, inflating the numerator, while `totalSample` used
 * `totalActual` — so a heavily-replaced month could report a completion rate
 * ABOVE 100 % and understate the remaining backlog. That is the phantom-backlog
 * symptom the totalActual fix was meant to kill, just moved into the ratio.
 *
 * Nothing on disk changes; this is the read-side counterpart.
 */
export function liveSampleRows(
  sample: Pick<SampleMasterData, "rows" | "replacedRowIds"> | null | undefined
): PreparedPopulationRow[] {
  if (!sample) return [];
  const retired = sample.replacedRowIds;
  if (!retired || retired.length === 0) return sample.rows;
  const retiredIds = new Set(retired);
  return sample.rows.filter((row) => !retiredIds.has(row.xrayImageId));
}

export async function appendSampleRow(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  newRow: PreparedPopulationRow,
  // Must match the mappings the month was drawn under. Omitted, getStageKey falls
  // back to DEFAULT_STAGE_MAPPINGS, so a workspace using custom stage aliases
  // classifies the replacement row as "unknown" and silently drops it from
  // stageAllocations — permanently under-counting the stage in every report.
  //
  // FALLBACK ONLY as of v103. A sample master drawn under current code carries
  // `stageMappingsSnapshot` — the resolved table the draw itself classified
  // against — and that wins over this parameter (see below). "Must match the
  // mappings the month was drawn under" was previously an unenforceable hope:
  // callers pass LIVE config, which an admin can edit at any time between the
  // draw and the replacement. This parameter now only decides the outcome for a
  // month drawn before the snapshot existed.
  stageMappings?: Partial<StageAliasMappings>,
  /** Id of the sample row this row replaces. Omit for a non-replacement append. */
  replacesXrayImageId?: string
): Promise<{ ok: true; data: SampleMasterData } | { ok: false; error: string }> {
  // Month lock gate — before the CAS loop so a closed month rejects loudly.
  await ensureMonthWritable(directoryHandle, monthFolderName);
  return casLoop<{ ok: true; data: SampleMasterData } | { ok: false; error: string }>(
    async (writeToken) => {
      const current = await loadSampleMaster(directoryHandle, monthFolderName);
      if (!current) {
        return { done: true, result: { ok: false as const, error: codedMessage("XQ-SMP-006") } };
      }
      const retiredIds = current.replacedRowIds ?? [];
      const appendsRow = !current.rows.some((r) => r.xrayImageId === newRow.xrayImageId);
      // Retire only a row that is actually in the sample and not already
      // retired, so a replayed replacement (the CAS loop, a crash-retry, or an
      // approval re-run) can never double-count the substitution.
      const deadRow =
        replacesXrayImageId !== undefined && !retiredIds.includes(replacesXrayImageId)
          ? current.rows.find((r) => r.xrayImageId === replacesXrayImageId) ?? null
          : null;
      if (!appendsRow && !deadRow) {
        return { done: true, result: { ok: true as const, data: current } };
      }
      // The dead row was already substituted — by a DIFFERENT row, since this
      // one is not in the sample (the same-row replay resolved above). Reachable
      // only from the XQ-DIST-005 crash state: an earlier replacement appended
      // its row and retired this dead id, then failed to write the events, and
      // the caller is now retrying with another candidate. Appending here would
      // be a plain enlargement (totalActual +1 forever) that also strands the
      // first replacement row in the sample with no owner. Refuse loudly; the
      // recovery is retrying with the original candidate, which resumes.
      if (appendsRow && replacesXrayImageId !== undefined && retiredIds.includes(replacesXrayImageId)) {
        return { done: true, result: { ok: false as const, error: codedMessage("XQ-SMP-008") } };
      }

      // Classify against the table the DRAW used, not the table live config
      // happens to hold now. `current` is already in hand here — this costs no
      // extra read. Falls back to the caller's live mappings for a legacy
      // master with no snapshot (deliberate: nothing is rewritten on read).
      const classifyMappings = current.stageMappingsSnapshot ?? stageMappings;

      const nextRevision = (current.revision ?? 0) + 1;
      const isCertScan = isCertScanRow(newRow);
      const deadIsCertScan = deadRow ? isCertScanRow(deadRow) : false;

      let portAllocations = current.portAllocations;
      let stageAllocations = current.stageAllocations;
      if (appendsRow) {
        portAllocations = adjustPortAllocations(portAllocations, newRow, 1);
        stageAllocations = adjustStageAllocations(stageAllocations, newRow, 1, classifyMappings);
      }
      if (deadRow) {
        portAllocations = adjustPortAllocations(portAllocations, deadRow, -1);
        stageAllocations = adjustStageAllocations(stageAllocations, deadRow, -1, classifyMappings);
      }

      const nextRows = appendsRow ? [...current.rows, newRow] : current.rows;
      const nextRetiredIds = deadRow ? [...retiredIds, deadRow.xrayImageId] : retiredIds;

      const updated: SampleMasterData = {
        ...current,
        revision: nextRevision,
        _writeToken: writeToken,
        // "Rows the sample currently consists of" — see SampleMasterData.totalActual.
        totalActual: nextRows.length - nextRetiredIds.length,
        certScanActual:
          current.certScanActual +
          (appendsRow && isCertScan ? 1 : 0) -
          (deadRow && deadIsCertScan ? 1 : 0),
        nonCertScanActual:
          current.nonCertScanActual +
          (appendsRow && !isCertScan ? 1 : 0) -
          (deadRow && !deadIsCertScan ? 1 : 0),
        portAllocations,
        stageAllocations,
        // Omit the field entirely while no row has ever been retired, so an
        // untouched month's file keeps the exact shape it was drawn with.
        ...(nextRetiredIds.length > 0 ? { replacedRowIds: nextRetiredIds } : {}),
        rows: nextRows,
      };
      const writeResult = await saveSampleMaster(directoryHandle, monthFolderName, updated);
      if (!writeResult.ok) {
        // Transient write error — let the CAS loop retry rather than aborting permanently.
        return { done: false };
      }
      const verify = await loadSampleMaster(directoryHandle, monthFolderName);
      if (verify?.revision === nextRevision && verify._writeToken === writeToken) {
        return {
          done: true,
          result: { ok: true as const, data: updated },
          verify: async () => {
            const recheck = await loadSampleMaster(directoryHandle, monthFolderName);
            return recheck?.revision === nextRevision && recheck._writeToken === writeToken;
          },
        };
      }
      return { done: false };
    },
    { context: "sampling:appendRow", conflictError: "تعارض في الكتابة: لم يتمكن النظام من إضافة سطر العينة بعد عدة محاولات." }
  );
}

/** One replacement to undo: `originalId` becomes live again, `replacementId` is retired. */
export type SampleReplacementRevert = { originalId: string; replacementId: string };

/**
 * Inverse of {@link appendSampleRow}'s substitution, for undoing an approved
 * replacement whose original had already been answered (v163.0,
 * `answerRelink.ts`). Swaps the two ids in `replacedRowIds` and moves every
 * count back: the replacement row stays in `rows` as the audit trail, exactly
 * as the original did while it was retired.
 *
 * Idempotent: a pair is applied only while the sample still shows the
 * original retired and the replacement live, and both rows exist. A call with
 * nothing to apply writes nothing, so a retry after a failed event append
 * resumes cleanly.
 */
export async function revertSampleReplacements(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  pairs: readonly SampleReplacementRevert[]
): Promise<{ ok: true; data: SampleMasterData } | { ok: false; error: string }> {
  await ensureMonthWritable(directoryHandle, monthFolderName);
  return casLoop<{ ok: true; data: SampleMasterData } | { ok: false; error: string }>(
    async (writeToken) => {
      const current = await loadSampleMaster(directoryHandle, monthFolderName);
      if (!current) {
        return { done: true, result: { ok: false as const, error: codedMessage("XQ-SMP-006") } };
      }
      const rowsById = new Map(current.rows.map((r) => [r.xrayImageId, r]));
      const retired = new Set(current.replacedRowIds ?? []);
      const classifyMappings = current.stageMappingsSnapshot;
      let { portAllocations, stageAllocations, certScanActual, nonCertScanActual } = current;
      let changed = false;
      for (const { originalId, replacementId } of pairs) {
        const original = rowsById.get(originalId);
        const replacement = rowsById.get(replacementId);
        if (!original || !replacement || !retired.has(originalId) || retired.has(replacementId)) continue;
        retired.delete(originalId);
        retired.add(replacementId);
        portAllocations = adjustPortAllocations(adjustPortAllocations(portAllocations, original, 1), replacement, -1);
        stageAllocations = adjustStageAllocations(
          adjustStageAllocations(stageAllocations, original, 1, classifyMappings), replacement, -1, classifyMappings
        );
        certScanActual += (isCertScanRow(original) ? 1 : 0) - (isCertScanRow(replacement) ? 1 : 0);
        nonCertScanActual += (isCertScanRow(original) ? 0 : 1) - (isCertScanRow(replacement) ? 0 : 1);
        changed = true;
      }
      if (!changed) return { done: true, result: { ok: true as const, data: current } };

      // Keep the array's order: the restored id leaves its slot, the retired one is appended.
      const nextRetiredIds = [
        ...(current.replacedRowIds ?? []).filter((id) => retired.has(id)),
        ...[...retired].filter((id) => !(current.replacedRowIds ?? []).includes(id)),
      ];
      const nextRevision = (current.revision ?? 0) + 1;
      const updated: SampleMasterData = {
        ...current,
        revision: nextRevision,
        _writeToken: writeToken,
        totalActual: current.rows.length - nextRetiredIds.length,
        certScanActual,
        nonCertScanActual,
        // A bucket the replacement itself created (nothing drawn there, no
        // population behind it) is empty again; keep it out of reports.
        portAllocations: portAllocations.filter((p) => p.populationSize > 0 || p.actualTotalDrawn > 0 || p.allocatedQuota > 0),
        stageAllocations: stageAllocations.filter((st) => st.populationSize > 0 || st.actualDrawn > 0 || st.targetQuota > 0),
        replacedRowIds: nextRetiredIds,
      };
      const writeResult = await saveSampleMaster(directoryHandle, monthFolderName, updated);
      if (!writeResult.ok) return { done: false };
      const verify = await loadSampleMaster(directoryHandle, monthFolderName);
      if (verify?.revision === nextRevision && verify._writeToken === writeToken) {
        return { done: true, result: { ok: true as const, data: updated } };
      }
      return { done: false };
    },
    { context: "sampling:revertReplacement", conflictError: "تعارض في الكتابة: لم يتمكن النظام من استعادة سطر العينة بعد عدة محاولات." }
  );
}

/**
 * Bulk counterpart of {@link appendSampleRow} for moving whole samples between
 * months (month merge, ad-hoc move, extra-sample import). Rows whose
 * `xrayImageId` is already in the sample are skipped and reported, never
 * overwritten. `retiredIds` lists moved rows that were already replaced in the
 * source sample; they stay retired here, so `totalActual` keeps counting live
 * rows only.
 */
export async function appendSampleRows(
  directoryHandle: DirectoryHandleLike,
  monthFolderName: string,
  newRows: readonly PreparedPopulationRow[],
  retiredIds: readonly string[] = []
): Promise<
  | { ok: true; data: SampleMasterData; appended: string[]; skipped: string[] }
  | { ok: false; error: string }
> {
  await ensureMonthWritable(directoryHandle, monthFolderName);
  return casLoop<
    | { ok: true; data: SampleMasterData; appended: string[]; skipped: string[] }
    | { ok: false; error: string }
  >(
    async (writeToken) => {
      const current = await loadSampleMaster(directoryHandle, monthFolderName);
      if (!current) {
        return { done: true, result: { ok: false as const, error: codedMessage("XQ-SMP-006") } };
      }
      const present = new Set(current.rows.map((r) => r.xrayImageId));
      const toAppend: PreparedPopulationRow[] = [];
      const skipped: string[] = [];
      for (const row of newRows) {
        if (present.has(row.xrayImageId)) {
          skipped.push(row.xrayImageId);
          continue;
        }
        present.add(row.xrayImageId);
        toAppend.push(row);
      }
      if (toAppend.length === 0) {
        return { done: true, result: { ok: true as const, data: current, appended: [], skipped } };
      }
      const appendedIds = new Set(toAppend.map((r) => r.xrayImageId));
      const priorRetired = current.replacedRowIds ?? [];
      const newlyRetired = retiredIds.filter((id) => appendedIds.has(id) && !priorRetired.includes(id));
      const retiredSet = new Set(newlyRetired);
      const classifyMappings = current.stageMappingsSnapshot;

      let portAllocations = current.portAllocations;
      let stageAllocations = current.stageAllocations;
      let certScanActual = current.certScanActual;
      let nonCertScanActual = current.nonCertScanActual;
      for (const row of toAppend) {
        if (retiredSet.has(row.xrayImageId)) continue;
        portAllocations = adjustPortAllocations(portAllocations, row, 1);
        stageAllocations = adjustStageAllocations(stageAllocations, row, 1, classifyMappings);
        if (isCertScanRow(row)) certScanActual += 1;
        else nonCertScanActual += 1;
      }
      const nextRows = [...current.rows, ...toAppend];
      const nextRetiredIds = [...priorRetired, ...newlyRetired];
      const nextRevision = (current.revision ?? 0) + 1;
      const updated: SampleMasterData = {
        ...current,
        revision: nextRevision,
        _writeToken: writeToken,
        totalActual: nextRows.length - nextRetiredIds.length,
        certScanActual,
        nonCertScanActual,
        portAllocations,
        stageAllocations,
        ...(nextRetiredIds.length > 0 ? { replacedRowIds: nextRetiredIds } : {}),
        rows: nextRows,
      };
      const writeResult = await saveSampleMaster(directoryHandle, monthFolderName, updated);
      if (!writeResult.ok) return { done: false };
      const verify = await loadSampleMaster(directoryHandle, monthFolderName);
      if (verify?.revision === nextRevision && verify._writeToken === writeToken) {
        return {
          done: true,
          result: { ok: true as const, data: updated, appended: [...appendedIds], skipped },
        };
      }
      return { done: false };
    },
    { context: "sampling:appendRows", conflictError: "تعارض في الكتابة: لم يتمكن النظام من إضافة أسطر العينة بعد عدة محاولات." }
  );
}
