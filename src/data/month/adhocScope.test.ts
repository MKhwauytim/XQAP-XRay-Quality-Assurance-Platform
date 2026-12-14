import { afterEach, describe, expect, it } from "vitest";

import type { AdhocIndexEntry } from "../adhocImport/adhocImportModel";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { adhocScopeExportLabel, filterByAdhocScope, getAdhocScope, isolatedImportsOf, setAdhocScope } from "./adhocScope";

function indexEntry(importId: string, importedAt: string, linkedMonths: string[], assignedRows = 3): AdhocIndexEntry {
  return {
    importId, fileName: `${importId}.xlsx`, importedBy: "admin", importedAt, status: "open",
    kind: "sample", totalRows: 3, validRows: 3, assignedRows, linkedMonths,
  };
}

const entry = (xrayImageId: string, adhocImportId?: string) =>
  ({ xrayImageId, ...(adhocImportId ? { adhocImportId } : {}) }) as unknown as DistributionEntry;

afterEach(() => setAdhocScope(null));

describe("isolatedImportsOf", () => {
  it("keeps assigned imports with no linked month, newest first", () => {
    const out = isolatedImportsOf([
      indexEntry("adh-1-old", "2026-11-01T00:00:00Z", []),
      indexEntry("adh-2-linked", "2026-12-01T00:00:00Z", ["6-june-2026"]),
      indexEntry("adh-3-empty", "2026-12-02T00:00:00Z", [], 0),
      indexEntry("adh-4-new", "2026-12-03T00:00:00Z", []),
    ]);
    expect(out.map((e) => e.importId)).toEqual(["adh-4-new", "adh-1-old"]);
  });
});

describe("filterByAdhocScope", () => {
  const rows = [entry("DEMO-1"), entry("ADHOC-adh-1-iso-X1", "adh-1-iso"), entry("ADHOC-adh-2-old-X1", "adh-2-old")];

  it("returns every row when no import is picked", () => {
    expect(filterByAdhocScope(rows, null, (e) => e)).toBe(rows);
  });

  it("keeps only the picked import's rows", () => {
    expect(filterByAdhocScope(rows, "adh-1-iso", (e) => e).map((e) => e.xrayImageId)).toEqual(["ADHOC-adh-1-iso-X1"]);
  });
});

describe("setAdhocScope", () => {
  it("stores the picked import and clears it", () => {
    setAdhocScope("adh-1-iso");
    expect(getAdhocScope()).toBe("adh-1-iso");
    setAdhocScope(null);
    expect(getAdhocScope()).toBeNull();
  });
});

describe("adhocScopeExportLabel", () => {
  const named = (xrayImageId: string, adhocImportId: string, adhocFileName: string) =>
    ({ xrayImageId, adhocImportId, adhocFileName }) as unknown as DistributionEntry;

  it("names the export after the month when no import is picked", () => {
    expect(adhocScopeExportLabel(null, [named("a", "adh-1", "cases.xlsx")], "5-May-2026")).toBe("5-May-2026");
  });

  it("names the export after the picked import's file, not the selected month", () => {
    const rows = [entry("m1"), named("a", "adh-1", "other.xlsx"), named("b", "adh-2", "isolated cases.xlsx")];
    expect(adhocScopeExportLabel("adh-2", rows, "5-May-2026")).toBe("isolated cases");
  });

  it("falls back to the import id when no row carries a file name", () => {
    expect(adhocScopeExportLabel("adh-9", [entry("x", "adh-9")], "5-May-2026")).toBe("adh-9");
  });
});
