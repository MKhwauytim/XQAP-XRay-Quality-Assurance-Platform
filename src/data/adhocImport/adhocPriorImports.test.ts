import { describe, expect, it } from "vitest";
import { createMemoryDirectory } from "../storage/memoryDirectory";
import { createWorkspaceStructure } from "../storage/fileSystemAccess";
import { saveAdhocRecord } from "./adhocImportStorage";
import { ADHOC_FIELD_CATALOG } from "./adhocFieldCatalog";
import { projectTable } from "./adhocRowProjection";
import type { AdhocRecord, AdhocRow } from "./adhocImportModel";
import { loadPreviouslyAttachedKeys, markPreviouslyAttached } from "./adhocPriorImports";

const MAY = { kind: "month", monthFolderName: "5-may-2026" } as const;

function row(id: string, valid = true): AdhocRow {
  return {
    rowKey: `s1:${id}`,
    mapped: { xrayImageId: id },
    validation: valid ? { valid: true } : { valid: false, reason: "x" },
    excludedByAdmin: false,
    assignments: [],
  };
}

function record(importId: string, rows: AdhocRow[], monthBinding: AdhocRecord["monthBinding"] = MAY): AdhocRecord {
  return {
    importId,
    schemaVersion: 2,
    fileName: "exceptional.xlsx",
    importedBy: "admin",
    importedAt: "2026-12-07T10:00:00.000Z",
    status: "open",
    kind: "sample",
    sourceKind: "file",
    mapping: { fields: { xrayImageId: { kind: "column", header: "id" } }, valueMappings: {} },
    fieldCatalog: ADHOC_FIELD_CATALOG,
    monthBinding,
    rows,
  };
}

describe("ad-hoc import accepts rows without L1/L2 results", () => {
  it("a row with blank results is valid", () => {
    const rows = projectTable({
      table: { sheetName: "s1", headers: ["id", "نتيجة المستوى الأول"], rows: [{ sourceRowNumber: 2, values: { id: "XR-9", "نتيجة المستوى الأول": "" } }] },
      mapping: { fields: { xrayImageId: { kind: "column", header: "id" }, xrayLevelOneResult: { kind: "column", header: "نتيجة المستوى الأول" } }, valueMappings: {} },
      catalog: ADHOC_FIELD_CATALOG,
      binding: MAY,
    });
    expect(rows[0].validation).toEqual({ valid: true });
  });
});

describe("markPreviouslyAttached", () => {
  it("marks only cases already attached for the same period", () => {
    const keys = new Set(["5-may-2026::XR-1"]);
    const out = markPreviouslyAttached([row("XR-1"), row("XR-2")], { monthBinding: MAY }, keys);
    expect(out[0].validation.valid).toBe(false);
    expect(out[1].validation).toEqual({ valid: true });
  });

  it("the same id attached for a different month is not a duplicate", () => {
    const keys = new Set(["4-april-2026::XR-1"]);
    const out = markPreviouslyAttached([row("XR-1")], { monthBinding: MAY }, keys);
    expect(out[0].validation).toEqual({ valid: true });
  });

  it("an import with no month never matches", () => {
    const out = markPreviouslyAttached([row("XR-1")], { monthBinding: { kind: "isolated" } }, new Set(["::XR-1"]));
    expect(out[0].validation).toEqual({ valid: true });
  });

  it("keeps an already-invalid row's own reason", () => {
    const out = markPreviouslyAttached([row("XR-1", false)], { monthBinding: MAY }, new Set(["5-may-2026::XR-1"]));
    expect(out[0].validation).toEqual({ valid: false, reason: "x" });
  });
});

describe("loadPreviouslyAttachedKeys", () => {
  it("collects valid rows of other imports and skips the import being edited", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");
    await saveAdhocRecord(root, record("adh-yesterday", [row("XR-1"), row("XR-2", false)]));
    await saveAdhocRecord(root, record("adh-today", [row("XR-3")]));

    const keys = await loadPreviouslyAttachedKeys(root, "adh-today");
    expect([...keys]).toEqual(["5-may-2026::XR-1"]);
  });
});
