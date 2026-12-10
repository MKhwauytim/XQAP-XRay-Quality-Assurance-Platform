// The same x-ray in a held file and elsewhere (owner, 2026-12-10): a finished
// answer elsewhere is copied onto the held case; an unfinished copy with
// someone else moves to the held employee, whose one answer is later written
// to it too. Nobody inspects the same image twice.
import { beforeEach, describe, expect, it } from "vitest";

import type { ItemAnswer } from "../answers/answerTypes";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { linksToReflect, planPriorityDuplicates, summarizeDuplicates, type DuplicateStore, type PriorityTarget } from "./priorityDuplicates";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import { createWorkspaceStructure, type DirectoryHandleLike } from "../storage/fileSystemAccess";
import { getPopulationMonthDir } from "../workspace/workspacePaths";
import { saveSampleMaster } from "../sampling/sampleStorage";
import type { SampleMasterData } from "../sampling/sampleTypes";
import type { PreparedPopulationRow } from "../population/populationTypes";
import { invalidateMonthLockCache } from "../population/monthLock";
import { appendDistributionEvents, loadDistributionLog } from "../distribution/distributionStorage";
import { buildAssignEvent, deriveCurrentDistribution } from "../distribution/distributionLog";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "../answers/answerStorage";
import { ADHOC_FIELD_CATALOG } from "../adhocImport/adhocFieldCatalog";
import { autoDetectMapping } from "../adhocImport/adhocMappingModel";
import { projectTable } from "../adhocImport/adhocRowProjection";
import { planAdhocAssignment } from "../adhocImport/adhocAssignmentPlan";
import { assignAdhocPlan, ensureAdhocSampleMaster } from "../adhocImport/adhocDistributionBridge";
import { saveAdhocRecord } from "../adhocImport/adhocImportStorage";
import { adhocMonthFolder, type AdhocRecord, type SourceTable } from "../adhocImport/adhocImportModel";
import type { UserPriority } from "../../auth/authTypes";
import { applyPriorityDuplicates, reflectPriorityAnswers, scanPriorityDuplicates } from "./priorityDuplicateActions";
import { loadPriorityEntries } from "./priorityEntries";

function answer(id: string, by: string, status: ItemAnswer["status"] = "submitted", at = "2026-05-02T00:00:00.000Z", value = "x"): ItemAnswer {
  return {
    xrayImageId: id, templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value }],
    lastSavedAt: at, submittedAt: status === "submitted" ? at : null, answeredBy: by, status,
  };
}

function entry(id: string, assignedTo: string, status: DistributionEntry["status"] = "pending"): DistributionEntry {
  return { xrayImageId: id, assignedTo, status } as unknown as DistributionEntry;
}

function store(folder: string, entries: DistributionEntry[], answers: ItemAnswer[] = [], extra: Partial<DuplicateStore> = {}): DuplicateStore {
  return { folder, entries, answers, unverifiable: false, closed: false, ...extra };
}

const HELD = "adhoc-iso";
const target = (orig: string, assignee = "ahmed"): PriorityTarget => ({
  folder: HELD, xrayImageId: `ADHOC-adh-1-iso-${orig}`, assignee, caseKey: `iso::${orig}`,
});
const heldStore = (...answers: ItemAnswer[]) =>
  store(HELD, [entry("ADHOC-adh-1-iso-X1", "ahmed"), entry("ADHOC-adh-1-iso-X2", "ahmed")], answers);
const finished = (a: ItemAnswer) => a.answers[0]?.value !== "no-image";

describe("planPriorityDuplicates", () => {
  it("copies the latest finished answer from elsewhere onto a held case with no answer of its own", () => {
    const plan = planPriorityDuplicates(
      [target("X1")],
      [heldStore(), store("5-May-2026", [entry("X1", "sara", "completed")], [answer("X1", "sara", "submitted", "2026-05-01T00:00:00Z")]),
        store("adhoc-old", [entry("ADHOC-adh-2-old-X1", "omar")], [answer("ADHOC-adh-2-old-X1", "omar", "submitted", "2026-06-01T00:00:00Z")])],
      finished
    );
    expect(plan.copy.map((c) => [c.target.xrayImageId, c.sourceFolder])).toEqual([["ADHOC-adh-1-iso-X1", "adhoc-old"]]);
    expect(plan.pull).toEqual([]);
  });

  it("never overwrites the held employee's own answer, draft included", () => {
    const plan = planPriorityDuplicates(
      [target("X1")],
      [heldStore(answer("ADHOC-adh-1-iso-X1", "ahmed", "draft")), store("5-May-2026", [entry("X1", "sara")], [answer("X1", "sara")])],
      finished
    );
    expect(plan.copy).toEqual([]);
  });

  it("takes unfinished copies from other employees, «لا يوجد صورة» included, and links them", () => {
    const plan = planPriorityDuplicates(
      [target("X1")],
      [heldStore(), store("5-May-2026", [entry("X1", "sara")], [answer("X1", "sara", "submitted", undefined, "no-image")]),
        store("adhoc-old", [entry("ADHOC-adh-2-old-X1", "ahmed")])],
      finished
    );
    // Owner, 2026-12-10: a «لا يوجد صورة» answer elsewhere is never carried over; the held case stays unanswered.
    expect(plan.copy).toEqual([]);
    expect(plan.pull).toEqual([{ folder: "5-May-2026", xrayImageId: "X1", from: "sara", to: "ahmed" }]);
    expect(plan.links.map((l) => [l.folder, l.xrayImageId])).toEqual([["5-May-2026", "X1"], ["adhoc-old", "ADHOC-adh-2-old-X1"]]);
  });

  it("leaves replaced and replacement-requested copies alone", () => {
    const plan = planPriorityDuplicates(
      [target("X1")],
      [heldStore(), store("m", [entry("X1", "sara", "replaced")]), store("n", [entry("X1", "sara", "replacement-requested")])],
      finished
    );
    expect(plan).toMatchObject({ copy: [], pull: [], links: [], skipped: [] });
  });

  it("reports a copy closed as complete without a finished answer instead of moving it", () => {
    const plan = planPriorityDuplicates(
      [target("X1")],
      [heldStore(), store("o", [entry("X1", "sara", "completed")], [answer("X1", "sara", "submitted", undefined, "no-image")])],
      finished
    );
    expect(plan.pull).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual(["completed-no-result"]);
  });

  it.each([
    ["month-closed", { closed: true }],
    ["answers-unverifiable", { unverifiable: true }],
  ] as const)("reports %s instead of moving the case", (reason, extra) => {
    const plan = planPriorityDuplicates([target("X1")], [heldStore(), store("m", [entry("X1", "sara")], [], extra)], finished);
    expect(plan.pull).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual([reason]);
  });

  it("does not choose between two held employees for one image", () => {
    const plan = planPriorityDuplicates([target("X1"), { ...target("X1", "nora"), xrayImageId: "ADHOC-adh-1-iso-R2-X1" }],
      [heldStore(), store("m", [entry("X1", "sara")])], finished);
    expect(plan.pull).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual(["several-assignees"]);
  });

  it("ignores cases that exist nowhere else", () => {
    expect(planPriorityDuplicates([target("X2")], [heldStore(), store("m", [entry("X1", "sara")])], finished))
      .toMatchObject({ copy: [], pull: [], links: [], skipped: [] });
  });
});

describe("summarizeDuplicates", () => {
  it("counts per folder, per employee losing cases, and per skip reason", () => {
    const plan = planPriorityDuplicates(
      [target("X1"), target("X2")],
      [heldStore(), store("m", [entry("X1", "sara"), entry("X2", "sara")], [answer("X2", "sara")]), store("c", [entry("X1", "omar")], [], { closed: true })],
      finished
    );
    expect(summarizeDuplicates(plan)).toEqual({
      cases: 2,
      folders: [{ folder: "m", copies: 2, finished: 1, unfinished: 1 }, { folder: "c", copies: 1, finished: 0, unfinished: 1 }],
      copied: 1,
      pulledFrom: [{ username: "sara", count: 1 }],
      skipped: [{ reason: "month-closed", count: 1 }],
    });
  });
});

describe("linksToReflect", () => {
  const link = { assignee: "ahmed", caseKey: "iso::X1", folder: "m", xrayImageId: "X1" };
  it("is due only for this employee's submitted held answer whose copy has none", () => {
    const held = new Map([["iso::X1", answer("ADHOC-adh-1-iso-X1", "ahmed")]]);
    expect(linksToReflect([link], "Ahmed", held, new Set())).toHaveLength(1);
    expect(linksToReflect([link], "sara", held, new Set())).toEqual([]);
    expect(linksToReflect([link], "ahmed", held, new Set(["m|X1"]))).toEqual([]);
    expect(linksToReflect([link], "ahmed", new Map([["iso::X1", answer("ADHOC-adh-1-iso-X1", "ahmed", "draft")]]), new Set())).toEqual([]);
  });
});

// ── End to end: the owner's three cases on one workspace ─────────────────────
const MONTH = "5-May-2026";
const ISOLATED = { kind: "isolated" } as const;

function sheet(ids: string[]): SourceTable {
  return {
    sheetName: "Sheet1",
    headers: ["معرف الأشعة", "اسم المنفذ"],
    rows: ids.map((id, i) => ({ sourceRowNumber: i + 2, values: { "معرف الأشعة": id, "اسم المنفذ": "جدة" } })),
  };
}

async function importAndAssign(root: DirectoryHandleLike, importId: string, ids: string[], employee: string): Promise<void> {
  const source = sheet(ids);
  const mapping = autoDetectMapping(source.headers, ADHOC_FIELD_CATALOG);
  const draft: AdhocRecord = {
    importId, schemaVersion: 2, fileName: `${importId}.xlsx`, importedBy: "admin", importedAt: "2026-12-10T08:00:00.000Z",
    status: "open", kind: "population", sourceKind: "file", mapping, fieldCatalog: ADHOC_FIELD_CATALOG, monthBinding: ISOLATED,
    rows: projectTable({ table: source, mapping, catalog: ADHOC_FIELD_CATALOG, binding: ISOLATED, seenIds: new Set() }),
  };
  const saved = await saveAdhocRecord(root, draft);
  await ensureAdhocSampleMaster(root, saved);
  const plan = planAdhocAssignment({ rows: saved.rows, mode: "fanout", targets: [{ username: employee }], importId });
  expect(await assignAdhocPlan(root, saved, plan.plan, "admin")).toMatchObject({ ok: true });
}

async function seedMonth(root: DirectoryHandleLike): Promise<void> {
  await getPopulationMonthDir(root, MONTH, true);
  const rows = ["X1", "X2"].map((id) => ({ xrayImageId: id, portName: "جدة", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow);
  await saveSampleMaster(root, MONTH, {
    rngSeed: "s", totalRequested: 2, totalActual: 2, certScanRequested: 0, nonCertScanRequested: 0, certScanActual: 0,
    nonCertScanActual: 2, portAllocations: [], stageAllocations: [], drawnAt: "2026-05-01T00:00:00.000Z", drawnBy: "admin", rows,
  } as SampleMasterData);
  await appendDistributionEvents(root, MONTH, [
    buildAssignEvent({ xrayImageId: "X1", assignedTo: "sara", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "X2", assignedTo: "sara", eventBy: "admin" }),
  ]);
  expect((await upsertItemAnswer(root, MONTH, "sara", answer("X2", "sara", "submitted", "2026-05-03T00:00:00.000Z", "سليمة"))).ok).toBe(true);
}

async function assigneeOf(root: DirectoryHandleLike, folder: string, id: string): Promise<string | undefined> {
  const { loadSampleMaster } = await import("../sampling/sampleStorage");
  const sample = await loadSampleMaster(root, folder);
  return deriveCurrentDistribution(await loadDistributionLog(root, folder), sample!.rows).entries.find((e) => e.xrayImageId === id)?.assignedTo;
}

describe("applyPriorityDuplicates + reflectPriorityAnswers", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
    __clearAnswerEventsCacheForTests();
  });

  it("handles a case with another employee in a month, in another import, and already answered", async () => {
    const root = createMemoryDirectory("dups") as DirectoryHandleLike;
    await createWorkspaceStructure(root, "admin");
    await seedMonth(root); // X1 with sara unanswered; X2 answered by sara
    await importAndAssign(root, "adh-2-old", ["X3"], "hihaloraini"); // X3 with hihaloraini, another import
    await upsertItemAnswer(root, adhocMonthFolder("adh-2-old"), "hihaloraini", answer("ADHOC-adh-2-old-X3", "hihaloraini", "draft"));
    await importAndAssign(root, "adh-1-iso", ["X1", "X2", "X3", "X4"], "jalgahamdi");

    const priority: UserPriority = {
      importId: "adh-1-iso", fileName: "adh-1-iso.xlsx", setBy: "admin", setAt: "2026-12-10T09:00:00.000Z",
      cases: ["X1", "X2", "X3", "X4"].map((id) => `adh-1-iso::${id}`),
    };
    // The preview the admin approves: where the cases are, and what will happen. Nothing written yet.
    const scan = await scanPriorityDuplicates(root, priority, "admin");
    expect(scan.summary).toEqual({
      cases: 3,
      folders: expect.arrayContaining([
        { folder: MONTH, copies: 2, finished: 1, unfinished: 1 },
        { folder: adhocMonthFolder("adh-2-old"), copies: 1, finished: 0, unfinished: 1 },
      ]),
      copied: 1,
      pulledFrom: expect.arrayContaining([{ username: "sara", count: 1 }, { username: "hihaloraini", count: 1 }]),
      skipped: [],
    });
    expect(scan.folderLabels[adhocMonthFolder("adh-2-old")]).toContain("adh-2-old.xlsx");
    expect(await assigneeOf(root, MONTH, "X1")).toBe("sara");

    const progress: string[] = [];
    const result = await applyPriorityDuplicates(root, priority, "admin", { scan, onProgress: (p) => progress.push(`${p.phase}:${p.done}/${p.total}`) });
    // Only the held store and the folders the preview found copies in are re-read.
    expect(progress.filter((p) => p.startsWith("read")).at(-1)).toBe("read:3/3");
    expect(progress.at(-1)).toBe("write:3/3");
    expect(result).toMatchObject({ copied: 1, pulled: 2, skipped: 0 });

    // 1 — the month case left sara for the held employee.
    expect(await assigneeOf(root, MONTH, "X1")).toBe("jalgahamdi");
    // 2 — the other import's case left its employee for the held employee.
    expect(await assigneeOf(root, adhocMonthFolder("adh-2-old"), "ADHOC-adh-2-old-X3")).toBe("jalgahamdi");
    // 3 — sara's finished result now reads as the held employee's on the held case.
    const iso = adhocMonthFolder("adh-1-iso");
    const copied = (await loadEmployeeAnswers(root, iso, "jalgahamdi")).items.find((i) => i.xrayImageId === "ADHOC-adh-1-iso-X2");
    expect(copied).toMatchObject({ status: "submitted", answers: [{ fieldId: "f", value: "سليمة" }] });

    // The held employee answers X1 and X3 once; the copies get the same answer.
    const linked: UserPriority = { ...priority, links: result.links };
    for (const id of ["X1", "X3"]) {
      await upsertItemAnswer(root, iso, "jalgahamdi", answer(`ADHOC-adh-1-iso-${id}`, "jalgahamdi", "submitted", "2026-12-10T10:00:00.000Z", "اشتباه"));
    }
    __clearAnswerEventsCacheForTests();
    const held = await loadPriorityEntries(root, "jalgahamdi", false, linked);
    const heldAnswers = (await loadEmployeeAnswers(root, iso, "jalgahamdi")).items;
    expect(await reflectPriorityAnswers(root, "jalgahamdi", linked, held, heldAnswers)).toBe(2);
    __clearAnswerEventsCacheForTests();
    expect((await loadEmployeeAnswers(root, MONTH, "jalgahamdi")).items.find((i) => i.xrayImageId === "X1")?.answers[0]?.value).toBe("اشتباه");
    expect((await loadEmployeeAnswers(root, adhocMonthFolder("adh-2-old"), "jalgahamdi")).items.find((i) => i.xrayImageId === "ADHOC-adh-2-old-X3")?.status).toBe("submitted");
    // Idempotent.
    expect(await reflectPriorityAnswers(root, "jalgahamdi", linked, held, heldAnswers)).toBe(0);
    expect((await applyPriorityDuplicates(root, priority, "admin")).pulled).toBe(0);
  });
});
