import { useSyncExternalStore } from "react";

import type { AdhocIndexEntry } from "../adhocImport/adhocImportModel";
import type { DistributionEntry } from "../distribution/distributionTypes";

/**
 * The isolated ad-hoc import picked in the top-right month selector, or null.
 *
 * Deliberately NOT the global month. An isolated import has no month, and 17
 * views read `useGlobalMonth()` — Population processing among them, which must
 * never read or write a `2-samples/adhoc-…` folder as if it were a month. So
 * the month stays as it was, and only the views that already list isolated
 * cases (the referrals queue and the results page) narrow to this import.
 * In memory only: a reload starts unscoped, like the rest of the session.
 */
let scope: string | null = null;
const listeners = new Set<() => void>();

export const ADHOC_SCOPE_OPTION_PREFIX = "adhoc-scope:";

export function getAdhocScope(): string | null {
  return scope;
}

export function setAdhocScope(importId: string | null): void {
  if (scope === importId) return;
  scope = importId;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAdhocScope(): string | null {
  return useSyncExternalStore(subscribe, getAdhocScope, getAdhocScope);
}

/** Imports with no month and at least one assignment, newest first. */
export function isolatedImportsOf(index: readonly AdhocIndexEntry[]): AdhocIndexEntry[] {
  return index
    .filter((entry) => entry.linkedMonths.length === 0 && entry.assignedRows > 0)
    .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
}

/** Keeps only the scoped import's rows; everything when no import is picked. */
export function filterByAdhocScope<T>(
  items: T[],
  importId: string | null,
  entryOf: (item: T) => DistributionEntry
): T[] {
  if (!importId) return items;
  return items.filter((item) => (entryOf(item) as { adhocImportId?: unknown }).adhocImportId === importId);
}

/**
 * What an export is named after: the picked import's file (extension dropped,
 * the export adds its own), or `monthLabel` when no import is picked. Without
 * this an isolated import exported under the month it is explicitly not part of.
 */
export function adhocScopeExportLabel(
  importId: string | null,
  entries: readonly DistributionEntry[],
  monthLabel: string
): string {
  if (!importId) return monthLabel;
  const match = entries.find((e) => (e as { adhocImportId?: unknown }).adhocImportId === importId) as
    | { adhocFileName?: unknown }
    | undefined;
  const fileName = typeof match?.adhocFileName === "string" ? match.adhocFileName.replace(/\.[^.]+$/, "") : "";
  return fileName || importId;
}
