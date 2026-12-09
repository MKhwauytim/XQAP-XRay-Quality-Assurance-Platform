import { describe, expect, it } from "vitest";
import { createMemoryDirectory } from "../storage/memoryDirectory";
import { createWorkspaceStructure } from "../storage/fileSystemAccess";
import { loadAdhocRecord, saveAdhocRecord } from "./adhocImportStorage";
import { ensureAdhocSampleMaster, loadAdhocSampleRows } from "./adhocDistributionBridge";
import { ADHOC_FIELD_CATALOG } from "./adhocFieldCatalog";
import { projectTable } from "./adhocRowProjection";
import type { AdhocRecord, AdhocRow } from "./adhocImportModel";
import {
  applyPriorFills,
  fileCaseScope,
  loadPreviouslyAttachedCases,
  markPreviouslyAttached,
  planPriorFills,
  type PriorCase,
} from "./adhocPriorImports";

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

function prior(id: string, mapped: AdhocRow["mapped"] = { xrayImageId: id }): [string, PriorCase] {
  return [`5-may-2026::${id}`, { importId: "adh-yesterday", rowKey: `s1:${id}`, mapped, assignees: [] }];
}

describe("markPreviouslyAttached", () => {
  it("marks only cases already attached for the same period", () => {
    const cases = new Map([prior("XR-1")]);
    const out = markPreviouslyAttached([row("XR-1"), row("XR-2")], { monthBinding: MAY }, cases);
    expect(out[0].validation.valid).toBe(false);
    expect(out[1].validation).toEqual({ valid: true });
  });

  it("the same id attached for a different month is not a duplicate", () => {
    const cases = new Map([["4-april-2026::XR-1", prior("XR-1")[1]]]);
    const out = markPreviouslyAttached([row("XR-1")], { monthBinding: MAY }, cases);
    expect(out[0].validation).toEqual({ valid: true });
  });

  it("an import with no month never matches", () => {
    const cases = new Map([["::XR-1", prior("XR-1")[1]]]);
    const out = markPreviouslyAttached([row("XR-1")], { monthBinding: { kind: "isolated" } }, cases);
    expect(out[0].validation).toEqual({ valid: true });
  });

  it("keeps an already-invalid row's own reason", () => {
    const out = markPreviouslyAttached([row("XR-1", false)], { monthBinding: MAY }, new Map([prior("XR-1")]));
    expect(out[0].validation).toEqual({ valid: false, reason: "x" });
  });

  it("says how many blank fields the save will fill", () => {
    const incoming = { ...row("XR-1"), mapped: { xrayImageId: "XR-1", xrayLevelOneResult: "سليمة", manifestNumber: "M-7" } };
    const out = markPreviouslyAttached([incoming], { monthBinding: MAY }, new Map([prior("XR-1")]));
    expect(out[0].validation).toMatchObject({ valid: false, reason: expect.stringContaining("ستُكمَل 2") });
  });
});

describe("planPriorFills", () => {
  it("fills only fields the earlier copy left blank, never a recorded value", () => {
    const incoming = { ...row("XR-1"), mapped: { xrayImageId: "XR-1", xrayLevelOneResult: "اشتباه", portName: "جدة" } };
    const cases = new Map([prior("XR-1", { xrayImageId: "XR-1", xrayLevelOneResult: "سليمة", portName: "" })]);
    expect(planPriorFills([incoming], { monthBinding: MAY }, cases)).toEqual([
      { importId: "adh-yesterday", rowKey: "s1:XR-1", xrayImageId: "XR-1", fields: { portName: "جدة" } },
    ]);
  });

  it("fills a field the earlier copy holds as a dash placeholder, never with a dash", () => {
    const incoming = { ...row("XR-1"), mapped: { xrayImageId: "XR-1", portName: "جدة", declarationNumber: "—" } };
    const cases = new Map([prior("XR-1", { xrayImageId: "XR-1", portName: "———", declarationNumber: "" })]);
    expect(planPriorFills([incoming], { monthBinding: MAY }, cases)[0].fields).toEqual({ portName: "جدة" });
  });

  it("plans nothing for a new case or one with nothing to fill", () => {
    const cases = new Map([prior("XR-1")]);
    expect(planPriorFills([row("XR-1"), row("XR-2")], { monthBinding: MAY }, cases)).toEqual([]);
  });
});

describe("loadPreviouslyAttachedCases", () => {
  it("collects valid rows of other imports and skips the import being edited", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");
    await saveAdhocRecord(root, record("adh-yesterday", [row("XR-1"), row("XR-2", false)]));
    await saveAdhocRecord(root, record("adh-today", [row("XR-3")]));

    const cases = await loadPreviouslyAttachedCases(root, "adh-today");
    expect([...cases.keys()]).toEqual(["5-may-2026::XR-1"]);
    expect(cases.get("5-may-2026::XR-1")).toMatchObject({ importId: "adh-yesterday", rowKey: "s1:XR-1" });
  });
});

describe("applyPriorFills", () => {
  it("fills the earlier import's record and the sample rows employees read", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");
    const yesterday = await saveAdhocRecord(root, record("adh-yesterday", [row("XR-1")]));
    await ensureAdhocSampleMaster(root, yesterday);

    const result = await applyPriorFills(root, [
      { importId: "adh-yesterday", rowKey: "s1:XR-1", xrayImageId: "XR-1", fields: { xrayLevelOneResult: "سليمة", manifestNumber: "M-7" } },
    ]);

    expect(result).toEqual({ filledCases: 1, filledFields: 2, skippedClosedImports: [] });
    const stored = await loadAdhocRecord(root, "adh-yesterday");
    expect(stored?.rows[0].mapped).toMatchObject({ xrayLevelOneResult: "سليمة", manifestNumber: "M-7" });
    const sample = await loadAdhocSampleRows(root, "adh-yesterday");
    expect(sample?.[0]).toMatchObject({ xrayLevelOneResult: "سليمة", manifestNumber: "M-7" });
  });

  it("re-reads the record: a value recorded since the plan is kept", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");
    const filled = { ...row("XR-1"), mapped: { xrayImageId: "XR-1", portName: "الرياض" } };
    await saveAdhocRecord(root, record("adh-yesterday", [filled]));

    const result = await applyPriorFills(root, [
      { importId: "adh-yesterday", rowKey: "s1:XR-1", xrayImageId: "XR-1", fields: { portName: "جدة" } },
    ]);

    expect(result.filledCases).toBe(0);
    expect((await loadAdhocRecord(root, "adh-yesterday"))?.rows[0].mapped.portName).toBe("الرياض");
  });

  it("leaves a closed import untouched and reports it", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");
    await saveAdhocRecord(root, { ...record("adh-yesterday", [row("XR-1")]), status: "closed" });

    const result = await applyPriorFills(root, [
      { importId: "adh-yesterday", rowKey: "s1:XR-1", xrayImageId: "XR-1", fields: { portName: "جدة" } },
    ]);

    expect(result).toEqual({ filledCases: 0, filledFields: 0, skippedClosedImports: ["adh-yesterday"] });
  });
});

describe("fileCaseScope", () => {
  it("names the file's own cases and the ones an earlier import attached, with their assignees", () => {
    const own = { ...row("XR-4"), assignments: [{ username: "emp" }] } as AdhocRow;
    const attachedEarlier = row("XR-1", false);
    const otherwiseInvalid = row("XR-8", false);
    const excluded = { ...row("XR-9"), excludedByAdmin: true };
    const attached = new Map<string, PriorCase>([
      ["5-may-2026::XR-1", { importId: "adh-day1", rowKey: "s1:XR-1", mapped: { xrayImageId: "XR-1" }, assignees: ["emp2"] }],
    ]);
    expect(fileCaseScope(record("adh-day2", [own, attachedEarlier, otherwiseInvalid, excluded]), attached)).toEqual({
      cases: ["adh-day2::XR-4", "adh-day1::XR-1"],
      assignees: ["emp", "emp2"],
    });
  });
});
