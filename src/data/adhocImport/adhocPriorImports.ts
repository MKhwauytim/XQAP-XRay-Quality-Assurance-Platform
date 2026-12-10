/**
 * «يرفق لي المميز اللي هو مو مكرر في نفس الفترة» (owner, 2026-12-08): attaching
 * the same file again — say tomorrow, once the 20 rows that were missing results
 * are complete — must add only the cases not already attached for that period.
 *
 * «للعينات الموجودة املأ البيانات الفارغة» (owner, 2026-12-09): a case already
 * attached is still not added twice, but each field the earlier import left
 * blank is filled from the new file. A recorded value is never overwritten.
 *
 * A "period" is the month a row links to (`resolveRowMonth`). A row of an
 * isolated import has no period, so it is never matched. Identity is the ORIGINAL x-ray image
 * id, never the `ADHOC-…` storage id, which differs per import by design.
 */
import { loadAdhocImportIndex, loadAdhocRecord, saveAdhocRecord } from "./adhocImportStorage";
import { resolveRowMonth } from "./adhocMonthBinding";
import { EXCEL_FILLABLE_FIELDS, isEmptyCellValue } from "./adhocFieldCatalog";
import { rewriteAdhocSampleAfterFieldFill } from "./adhocDistributionBridge";
import type { AdhocMappedRow, AdhocRecord, AdhocRow } from "./adhocImportModel";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";

/** Where an already-attached case lives: the earlier import and its row. */
export type PriorCase = {
  importId: string;
  rowKey: string;
  mapped: AdhocMappedRow;
  /** Who the earlier import assigned this case to. */
  assignees: string[];
};

/** Blank fields of one earlier-attached case, and the values the new file brings for them. */
export type PriorFill = {
  importId: string;
  rowKey: string;
  xrayImageId: string;
  fields: Record<string, string>;
};

export type PriorFillResult = {
  filledCases: number;
  filledFields: number;
  /** Earlier imports that are closed, so their cases were left as they are. */
  skippedClosedImports: string[];
};

/** `month::id`, or null for a row with no period. */
function periodKey(binding: AdhocRecord["monthBinding"], row: AdhocRow): string | null {
  const month = resolveRowMonth(binding, row.mapped);
  const id = row.mapped.xrayImageId;
  return month && id ? `${month}::${id}` : null;
}

/** Every case already attached by another import, keyed by period and original id. */
export async function loadPreviouslyAttachedCases(
  directoryHandle: DirectoryHandleLike,
  excludeImportId: string
): Promise<Map<string, PriorCase>> {
  const index = await loadAdhocImportIndex(directoryHandle);
  const records = await Promise.all(
    index
      .filter((entry) => entry.importId !== excludeImportId)
      .map((entry) => loadAdhocRecord(directoryHandle, entry.importId))
  );
  const cases = new Map<string, PriorCase>();
  for (const record of records) {
    if (!record) continue;
    for (const row of record.rows) {
      if (!row.validation.valid || row.excludedByAdmin) continue;
      const key = periodKey(record.monthBinding, row);
      if (key !== null && !cases.has(key)) {
        cases.set(key, {
          importId: record.importId,
          rowKey: row.rowKey,
          mapped: row.mapped,
          assignees: row.assignments.map((assignment) => assignment.username),
        });
      }
    }
  }
  return cases;
}

/** The fields `prior` leaves blank that `incoming` carries. */
function blankFields(prior: AdhocMappedRow, incoming: AdhocMappedRow): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const field of EXCEL_FILLABLE_FIELDS) {
    const value = incoming[field];
    if (isEmptyCellValue(prior[field]) && typeof value === "string" && !isEmptyCellValue(value)) fields[field] = value;
  }
  return fields;
}

/**
 * One fill per valid incoming row whose case another import already attached
 * for the same period and whose stored copy has a blank field the file fills.
 */
export function planPriorFills(
  rows: readonly AdhocRow[],
  record: Pick<AdhocRecord, "monthBinding">,
  attached: ReadonlyMap<string, PriorCase>
): PriorFill[] {
  const fills: PriorFill[] = [];
  for (const row of rows) {
    if (!row.validation.valid) continue;
    const key = periodKey(record.monthBinding, row);
    const prior = key === null ? undefined : attached.get(key);
    if (!prior) continue;
    const fields = blankFields(prior.mapped, row.mapped);
    if (Object.keys(fields).length > 0) {
      fills.push({ importId: prior.importId, rowKey: prior.rowKey, xrayImageId: row.mapped.xrayImageId as string, fields });
    }
  }
  return fills;
}

function previouslyAttachedProblem(xrayImageId: string, filledFields: number): string {
  if (filledFields > 0) {
    return `معرّف الأشعة «${xrayImageId}» سبق إرفاقه لنفس الفترة — لن يُضاف مرة أخرى، وستُكمَل ${filledFields} من حقوله الفارغة عند الحفظ.`;
  }
  return `معرّف الأشعة «${xrayImageId}» سبق إرفاقه لنفس الفترة في استيراد سابق — لن يُضاف مرة أخرى.`;
}

/**
 * Marks a valid row invalid when its case was already attached for the same
 * period by another import, saying how many blanks the save will fill. Rows
 * already invalid keep their own reason.
 */
export function markPreviouslyAttached(
  rows: readonly AdhocRow[],
  record: Pick<AdhocRecord, "monthBinding">,
  attached: ReadonlyMap<string, PriorCase>
): AdhocRow[] {
  return rows.map((row) => {
    if (!row.validation.valid) return row;
    const key = periodKey(record.monthBinding, row);
    const prior = key === null ? undefined : attached.get(key);
    if (!prior) return row;
    const filled = Object.keys(blankFields(prior.mapped, row.mapped)).length;
    return { ...row, validation: { valid: false, reason: previouslyAttachedProblem(row.mapped.xrayImageId as string, filled) } };
  });
}

/** Applies one import's fills to a freshly read record; only fields still blank change. */
function fillRecord(record: AdhocRecord, fills: readonly PriorFill[]): { record: AdhocRecord; cases: number; fields: number } {
  const byRowKey = new Map(fills.map((fill) => [fill.rowKey, fill.fields]));
  let cases = 0;
  let fields = 0;
  const rows = record.rows.map((row) => {
    const incoming = byRowKey.get(row.rowKey);
    if (!incoming) return row;
    const added = blankFields(row.mapped, incoming);
    const count = Object.keys(added).length;
    if (count === 0) return row;
    cases += 1;
    fields += count;
    return { ...row, mapped: { ...row.mapped, ...added } };
  });
  return { record: { ...record, rows }, cases, fields };
}

/**
 * Writes the fills into each earlier import: its record, then its sample rows
 * and distribution cache, so employees see the filled values. Each record is
 * re-read first, so a value recorded since the plan was made is kept.
 */
export async function applyPriorFills(
  directoryHandle: DirectoryHandleLike,
  fills: readonly PriorFill[]
): Promise<PriorFillResult> {
  const result: PriorFillResult = { filledCases: 0, filledFields: 0, skippedClosedImports: [] };
  const byImport = new Map<string, PriorFill[]>();
  for (const fill of fills) byImport.set(fill.importId, [...(byImport.get(fill.importId) ?? []), fill]);

  for (const [importId, importFills] of byImport) {
    const current = await loadAdhocRecord(directoryHandle, importId);
    if (!current) continue;
    if (current.status === "closed") {
      result.skippedClosedImports.push(importId);
      continue;
    }
    const filled = fillRecord(current, importFills);
    if (filled.cases === 0) continue;
    const saved = await saveAdhocRecord(directoryHandle, filled.record);
    await rewriteAdhocSampleAfterFieldFill(directoryHandle, saved);
    result.filledCases += filled.cases;
    result.filledFields += filled.fields;
  }
  return result;
}

/** The cases one file stands for, wherever they were attached, and who holds them. */
export type FileCaseScope = {
  /** `importId::originalXrayImageId`, one per case. */
  cases: string[];
  assignees: string[];
};

/**
 * Every case `record`'s file names: its own valid rows, plus the rows an
 * earlier import already attached for the same period. Rows invalid for any
 * other reason name no case.
 */
export function fileCaseScope(record: AdhocRecord, attached: ReadonlyMap<string, PriorCase>): FileCaseScope {
  const cases = new Set<string>();
  const assignees = new Set<string>();
  for (const row of record.rows) {
    const id = row.mapped.xrayImageId;
    if (typeof id !== "string" || id === "" || row.excludedByAdmin) continue;
    if (row.validation.valid) {
      cases.add(`${record.importId}::${id}`);
      row.assignments.forEach((assignment) => assignees.add(assignment.username));
      continue;
    }
    const key = periodKey(record.monthBinding, row);
    const prior = key === null ? undefined : attached.get(key);
    if (!prior) continue;
    cases.add(`${prior.importId}::${id}`);
    prior.assignees.forEach((username) => assignees.add(username));
  }
  return { cases: [...cases], assignees: [...assignees] };
}
