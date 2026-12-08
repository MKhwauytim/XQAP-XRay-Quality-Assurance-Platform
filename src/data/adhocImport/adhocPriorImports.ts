/**
 * «يرفق لي المميز اللي هو مو مكرر في نفس الفترة» (owner, 2026-12-08): attaching
 * the same file again — say tomorrow, once the 20 rows that were missing results
 * are complete — must add only the cases not already attached for that period.
 *
 * A "period" is the month a row links to (`resolveRowMonth`). A row of an
 * isolated import has no period, so it is never matched. Identity is the ORIGINAL x-ray image
 * id, never the `ADHOC-…` storage id, which differs per import by design.
 */
import { loadAdhocImportIndex, loadAdhocRecord } from "./adhocImportStorage";
import { resolveRowMonth } from "./adhocMonthBinding";
import type { AdhocRecord, AdhocRow } from "./adhocImportModel";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";

/** `month::id`, or null for a row with no period. */
function periodKey(binding: AdhocRecord["monthBinding"], row: AdhocRow): string | null {
  const month = resolveRowMonth(binding, row.mapped);
  const id = row.mapped.xrayImageId;
  return month && id ? `${month}::${id}` : null;
}

function attachedKeysOf(record: AdhocRecord): string[] {
  return record.rows
    .filter((row) => row.validation.valid && !row.excludedByAdmin)
    .map((row) => periodKey(record.monthBinding, row))
    .filter((key): key is string => key !== null);
}

/** Every case already attached by another import, keyed by period and original id. */
export async function loadPreviouslyAttachedKeys(
  directoryHandle: DirectoryHandleLike,
  excludeImportId: string
): Promise<Set<string>> {
  const index = await loadAdhocImportIndex(directoryHandle);
  const records = await Promise.all(
    index
      .filter((entry) => entry.importId !== excludeImportId)
      .map((entry) => loadAdhocRecord(directoryHandle, entry.importId))
  );
  const keys = new Set<string>();
  for (const record of records) {
    if (record) for (const key of attachedKeysOf(record)) keys.add(key);
  }
  return keys;
}

function previouslyAttachedProblem(xrayImageId: string): string {
  return `معرّف الأشعة «${xrayImageId}» سبق إرفاقه لنفس الفترة في استيراد سابق — لن يُضاف مرة أخرى.`;
}

/**
 * Marks a valid row invalid when its case was already attached for the same
 * period by another import. Rows already invalid keep their own reason.
 */
export function markPreviouslyAttached(
  rows: readonly AdhocRow[],
  record: Pick<AdhocRecord, "monthBinding">,
  attachedKeys: ReadonlySet<string>
): AdhocRow[] {
  return rows.map((row) => {
    if (!row.validation.valid) return row;
    const key = periodKey(record.monthBinding, row);
    if (key === null || !attachedKeys.has(key)) return row;
    return { ...row, validation: { valid: false, reason: previouslyAttachedProblem(row.mapped.xrayImageId as string) } };
  });
}
