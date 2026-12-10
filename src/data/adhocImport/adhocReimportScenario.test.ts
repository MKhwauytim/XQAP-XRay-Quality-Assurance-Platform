/*
 * The owner's re-import scenario, end to end (2026-12-09): an exceptional file
 * attached to a month and assigned, with empty and dashed cells; then a second
 * file for the same month whose new information sits in DIFFERENT, reordered
 * columns, plus cases the first file did not have. Runs the same steps the
 * wizard runs (auto-detected mapping → projection → prior-import check → save →
 * fill), then reads what the employee's queue reads.
 */
import { describe, expect, it } from "vitest";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import { createWorkspaceStructure } from "../storage/fileSystemAccess";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import { ADHOC_FIELD_CATALOG } from "./adhocFieldCatalog";
import { autoDetectMapping } from "./adhocMappingModel";
import { projectTable } from "./adhocRowProjection";
import { planAdhocAssignment } from "./adhocAssignmentPlan";
import { assignAdhocPlan, ensureAdhocSampleMaster } from "./adhocDistributionBridge";
import { saveAdhocRecord } from "./adhocImportStorage";
import { loadAdhocEntriesForEmployeeView, displayXrayImageId } from "./adhocImportEmployeeView";
import { applyPriorFills, loadPreviouslyAttachedCases, markPreviouslyAttached, planPriorFills } from "./adhocPriorImports";
import type { AdhocRecord, SourceTable } from "./adhocImportModel";

const MAY = { kind: "month", monthFolderName: "5-May-2026" } as const;
const EMPLOYEE = "jalgahamdi";

function table(headers: string[], rows: string[][]): SourceTable {
  return {
    sheetName: "Sheet1",
    headers,
    rows: rows.map((cells, i) => ({
      sourceRowNumber: i + 2,
      values: Object.fromEntries(headers.map((header, k) => [header, cells[k]])),
    })),
  };
}

/** What the wizard holds after step 2 → 3 for a file, against what is already attached. */
async function reviewFile(root: DirectoryHandleLike, importId: string, source: SourceTable) {
  const mapping = autoDetectMapping(source.headers, ADHOC_FIELD_CATALOG);
  const draft: AdhocRecord = {
    importId,
    schemaVersion: 2,
    fileName: `${importId}.xlsx`,
    importedBy: "admin",
    importedAt: "2026-12-09T08:00:00.000Z",
    status: "open",
    kind: "population",
    sourceKind: "file",
    mapping,
    fieldCatalog: ADHOC_FIELD_CATALOG,
    monthBinding: MAY,
    rows: [],
  };
  const projected = projectTable({ table: source, mapping, catalog: ADHOC_FIELD_CATALOG, binding: MAY, seenIds: new Set() });
  const prior = await loadPreviouslyAttachedCases(root, importId);
  const rows = markPreviouslyAttached(projected, draft, prior);
  return { record: { ...draft, rows }, priorFills: planPriorFills(projected, draft, prior) };
}

async function employeeRows(root: DirectoryHandleLike) {
  const entries = await loadAdhocEntriesForEmployeeView(root, EMPLOYEE, false);
  return new Map(entries.map((entry) => [displayXrayImageId(entry), entry.row as Record<string, unknown>]));
}

describe("re-importing exceptional cases to the same month", () => {
  it("fills the assigned cases' empty and dashed fields from new columns and adds only the new cases", async () => {
    const root = createMemoryDirectory();
    await createWorkspaceStructure(root, "admin");

    // Day 1: results and several columns still empty or dashed.
    const day1 = await reviewFile(root, "adh-day1", table(
      ["معرف الأشعة", "اسم المنفذ", "نتيجة المستوى الأول", "نتيجة المستوى الثاني", "رقم البيان", "رقم اللوحة"],
      [
        ["XR-1", "جدة", "", "—", "-", "P-1"],
        ["XR-2", "———", "سليمة", "سليمة", "D-2", "-"],
        ["XR-3", "الرياض", "", "", "", "P-3"],
      ]
    ));
    expect(day1.record.rows.every((row) => row.validation.valid)).toBe(true);
    const saved1 = await saveAdhocRecord(root, day1.record);
    await ensureAdhocSampleMaster(root, saved1);
    const plan = planAdhocAssignment({ rows: saved1.rows, mode: "fanout", targets: [{ username: EMPLOYEE }], importId: saved1.importId });
    expect((await assignAdhocPlan(root, saved1, plan.plan, "admin")).ok).toBe(true);

    const statusBefore = (await loadAdhocEntriesForEmployeeView(root, EMPLOYEE, false))
      .map((entry) => [displayXrayImageId(entry), entry.assignedTo, entry.status])
      .sort();
    expect(statusBefore).toHaveLength(3);
    const before = await employeeRows(root);
    expect(before.get("XR-1")).toMatchObject({ xrayLevelOneResult: "", portName: "جدة" });

    // Day 2: the same cases plus two new ones, columns reordered, renamed and
    // extended (manifest, chassis), and the old dashes still in a few cells.
    const day2 = await reviewFile(root, "adh-day2", table(
      ["رقم المنافيست", "نتيجة المستوى الثاني للأشعة", "رقم الاشعة الفريد", "معرف الاشعة", "نتيجة المستوى الاول", "اسم المنفذ", "رقم البيان المبدئي", "رقم الهيكل", "رقم اللوحة"],
      [
        ["M-1", "اشتباه", "x", "XR-1", "سليمة", "مكة", "D-1", "CH-1", "P-1-NEW"],
        ["M-2", "اشتباه", "x", "XR-2", "اشتباه", "الدمام", "—", "", "P-2"],
        ["—", "سليمة", "x", "XR-3", "سليمة", "", "D-3", "CH-3", "P-3"],
        ["M-4", "سليمة", "x", "XR-4", "", "تبوك", "D-4", "", ""],
        ["M-5", "", "x", "XR-5", "", "", "", "", ""],
      ]
    ));

    // The review step: only the two new cases are valid; the three existing ones explain the fill.
    expect(day2.record.rows.filter((row) => row.validation.valid).map((row) => row.mapped.xrayImageId)).toEqual(["XR-4", "XR-5"]);
    expect(day2.priorFills.map((fill) => [fill.xrayImageId, fill.fields])).toEqual([
      ["XR-1", { declarationNumber: "D-1", chassisNumber: "CH-1", xrayLevelOneResult: "سليمة", xrayLevelTwoResult: "اشتباه", manifestNumber: "M-1" }],
      ["XR-2", { portName: "الدمام", plateOrContainerNumber: "P-2", manifestNumber: "M-2" }],
      ["XR-3", { declarationNumber: "D-3", chassisNumber: "CH-3", xrayLevelOneResult: "سليمة", xrayLevelTwoResult: "سليمة" }],
    ]);

    // Save: the new import is written, then the earlier import's cases are filled.
    const saved2 = await saveAdhocRecord(root, day2.record);
    await ensureAdhocSampleMaster(root, saved2);
    const result = await applyPriorFills(root, day2.priorFills);
    expect(result).toEqual({ filledCases: 3, filledFields: 12, skippedClosedImports: [] });

    // What the employee's queue now shows for the assigned cases.
    const after = await employeeRows(root);
    expect(after.get("XR-1")).toMatchObject({
      portName: "جدة", // recorded on day 1 — never overwritten
      xrayLevelOneResult: "سليمة",
      xrayLevelTwoResult: "اشتباه", // was "—"
      declarationNumber: "D-1", // was "-"
      manifestNumber: "M-1",
    });
    expect(after.get("XR-1")?.plateOrContainerNumber).toBe("P-1"); // recorded plate kept
    expect(after.get("XR-2")).toMatchObject({
      portName: "الدمام", plateOrContainerNumber: "P-2", xrayLevelOneResult: "سليمة", declarationNumber: "D-2", manifestNumber: "M-2",
    });

    // The cases themselves are untouched: same entries, same employee, same status.
    const statusOf = async () =>
      (await loadAdhocEntriesForEmployeeView(root, EMPLOYEE, false))
        .map((entry) => [displayXrayImageId(entry), entry.assignedTo, entry.status])
        .sort();
    expect(await statusOf()).toEqual(statusBefore);
    expect(after.get("XR-3")).toMatchObject({ xrayLevelOneResult: "سليمة", declarationNumber: "D-3" });
    expect(after.get("XR-3")?.manifestNumber ?? null).toBeNull(); // the file's "—" is not a value

    // Saving the same file again changes nothing more.
    const again = await reviewFile(root, "adh-day2-again", table(
      ["معرف الأشعة", "اسم المنفذ"],
      [["XR-1", "مكة"]]
    ));
    expect(again.priorFills).toEqual([]);
  });
});
