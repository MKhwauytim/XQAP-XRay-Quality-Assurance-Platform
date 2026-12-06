// Answers already on the share that read as "not inspected" because the case
// moved after it was answered (a transfer approved, or a direct reassignment).
// The repair returns each such case to whoever answered it, with one ordinary
// `reassigned` event, so every view sees it as done without copying or moving
// a single answer.
import { beforeEach, describe, expect, it } from "vitest";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../population/populationTypes";
import { closeMonth, invalidateMonthLockCache } from "../population/monthLock";
import type { MonthManifestData } from "../population/monthTypes";
import { getPopulationMonthDir } from "../workspace/workspacePaths";
import { safeWriteJson } from "../storage/safeWrite";
import { liveSampleRows, loadSampleMaster, saveSampleMaster } from "../sampling/sampleStorage";
import { executeReplacement } from "../distribution/replacement";
import type { SampleMasterData } from "../sampling/sampleTypes";
import { appendDistributionEvents, loadDistributionLog } from "../distribution/distributionStorage";
import { buildAssignEvent, buildReassignEvent, deriveCurrentDistribution } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { __clearAnswerEventsCacheForTests, upsertItemAnswer } from "../answers/answerStorage";
import type { EmployeeAnswerFile, ItemAnswer } from "../answers/answerTypes";
import { applyAnswerRelink, planAnswerRelink } from "./answerRelink";

const MONTH = "5-May-2026";

function row(id: string): PreparedPopulationRow {
  return { xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" } as unknown as PreparedPopulationRow;
}

function answer(id: string, by: string, status: ItemAnswer["status"] = "submitted"): ItemAnswer {
  return {
    xrayImageId: id, templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
    lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: status === "submitted" ? "2026-05-02T00:00:00.000Z" : null,
    answeredBy: by, status,
  };
}

function entry(id: string, assignedTo: string, status: DistributionEntry["status"] = "pending", replacedById?: string): DistributionEntry {
  return { xrayImageId: id, assignedTo, status, replacedById: replacedById ?? null } as unknown as DistributionEntry;
}

function file(username: string, items: ItemAnswer[], unreadable = false): EmployeeAnswerFile {
  return { username, monthFolderName: MONTH, items, ...(unreadable ? { unreadableSegments: ["x.ndjson"] } : {}) };
}

describe("planAnswerRelink", () => {
  it("returns a case to the one employee who answered it", () => {
    const plan = planAnswerRelink([entry("A1", "emp2")], [file("emp1", [answer("A1", "emp1")]), file("emp2", [])]);
    expect(plan.relink).toEqual([{ xrayImageId: "A1", currentAssignee: "emp2", answeredBy: "emp1", submittedAt: "2026-05-02T00:00:00.000Z" }]);
    expect(plan.skipped).toEqual([]);
  });

  it("leaves every case alone that has no answer elsewhere, or is answered by its own assignee", () => {
    const plan = planAnswerRelink(
      [entry("A1", "emp1"), entry("A2", "emp2")],
      [file("emp1", [answer("A1", "emp1")]), file("emp2", [])]
    );
    expect(plan).toEqual({ relink: [], restore: [], recover: [], skipped: [] });
  });

  it("matches the assignee case-insensitively", () => {
    expect(planAnswerRelink([entry("A1", "emp1")], [file("Emp1", [answer("A1", "Emp1")])])).toEqual({ relink: [], restore: [], recover: [], skipped: [] });
  });

  it.each([
    ["assignee-also-answered", [entry("A1", "emp2")], [file("emp1", [answer("A1", "emp1")]), file("emp2", [answer("A1", "emp2")])]],
    ["assignee-has-draft", [entry("A1", "emp2")], [file("emp1", [answer("A1", "emp1")]), file("emp2", [answer("A1", "emp2", "draft")])]],
    ["multiple-answerers", [entry("A1", "emp3")], [file("emp1", [answer("A1", "emp1")]), file("emp2", [answer("A1", "emp2")])]],
    ["entry-replaced", [entry("A1", "emp2", "replaced")], [file("emp1", [answer("A1", "emp1")])]],
    ["entry-completed", [entry("A1", "emp2", "completed")], [file("emp1", [answer("A1", "emp1")])]],
    ["answers-unverifiable", [entry("A1", "emp2")], [file("emp1", [answer("A1", "emp1")]), file("emp2", [], true)]],
  ] as const)("skips with %s", (reason, entries, files) => {
    const plan = planAnswerRelink([...entries], [...files]);
    expect(plan.relink).toEqual([]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual([reason]);
  });
});

describe("planAnswerRelink — a case replaced after its assignee answered it (v163.0)", () => {
  const replaced = entry("X", "emp1", "replaced", "Y");

  it("restores the original and withdraws its untouched replacement", () => {
    const plan = planAnswerRelink([replaced, entry("Y", "emp1")], [file("emp1", [answer("X", "emp1")])]);
    expect(plan.restore).toEqual([{ xrayImageId: "X", assignee: "emp1", replacementId: "Y" }]);
    expect(plan.relink).toEqual([]);
    expect(plan.skipped).toEqual([]);
  });

  it("ignores a replaced case whose assignee only left a draft", () => {
    expect(planAnswerRelink([replaced, entry("Y", "emp1")], [file("emp1", [answer("X", "emp1", "draft")])]))
      .toEqual({ relink: [], restore: [], recover: [], skipped: [] });
  });

  it.each([
    ["replacement-answered", [replaced, entry("Y", "emp1")], [file("emp1", [answer("X", "emp1"), answer("Y", "emp1", "draft")])]],
    ["replacement-answered", [replaced, entry("Y", "emp2")], [file("emp1", [answer("X", "emp1")]), file("emp2", [answer("Y", "emp2")])]],
    ["replacement-not-pending", [replaced, entry("Y", "emp1", "completed")], [file("emp1", [answer("X", "emp1"), answer("Y", "emp1")])]],
    ["replacement-not-pending", [replaced], [file("emp1", [answer("X", "emp1")])]],
    ["answers-unverifiable", [replaced, entry("Y", "emp2")], [file("emp1", [answer("X", "emp1")]), file("emp2", [], true)]],
  ] as const)("reports %s and touches nothing", (reason, entries, files) => {
    const plan = planAnswerRelink([...entries], [...files]);
    expect(plan.restore).toEqual([]);
    expect(plan.skipped.map((skip) => skip.reason)).toEqual([reason]);
  });
});

async function seedTransferredAfterAnswer(root: DirectoryHandleLike): Promise<void> {
  await saveSampleMaster(root, MONTH, {
    rngSeed: "s", totalRequested: 2, totalActual: 2, certScanRequested: 0, nonCertScanRequested: 0,
    certScanActual: 0, nonCertScanActual: 2, portAllocations: [], stageAllocations: [],
    drawnAt: new Date().toISOString(), drawnBy: "admin", rows: [row("A1"), row("A2")],
  } as SampleMasterData);
  await appendDistributionEvents(root, MONTH, [
    buildAssignEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "A2", assignedTo: "emp1", eventBy: "admin" }),
  ]);
  expect((await upsertItemAnswer(root, MONTH, "emp1", answer("A1", "emp1"))).ok).toBe(true);
  await appendDistributionEvents(root, MONTH, [
    buildReassignEvent({ xrayImageId: "A1", assignedTo: "emp1", reassignedTo: "emp2", eventBy: "sup1" }),
  ]);
}

describe("applyAnswerRelink", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
    __clearAnswerEventsCacheForTests();
  });

  it("re-links the answered case to its answerer, once", async () => {
    const root = createMemoryDirectory("relink") as DirectoryHandleLike;
    await seedTransferredAfterAnswer(root);

    const first = await applyAnswerRelink(root, MONTH, "admin");
    expect(first.ok && first.relinked.map((c) => c.xrayImageId)).toEqual(["A1"]);
    const current = deriveCurrentDistribution(await loadDistributionLog(root, MONTH), [row("A1"), row("A2")]);
    expect(current.entries.find((e) => e.xrayImageId === "A1")?.assignedTo).toBe("emp1");

    const before = (await loadDistributionLog(root, MONTH)).events.length;
    const second = await applyAnswerRelink(root, MONTH, "admin");
    expect(second.ok && second.relinked).toEqual([]);
    expect((await loadDistributionLog(root, MONTH)).events.length).toBe(before);
  });

  it("restores a case replaced after it was answered: the answer shows again and the replacement is withdrawn, once", async () => {
    const root = createMemoryDirectory("restore") as DirectoryHandleLike;
    await saveSampleMaster(root, MONTH, {
      rngSeed: "s", totalRequested: 2, totalActual: 2, certScanRequested: 0, nonCertScanRequested: 0,
      certScanActual: 0, nonCertScanActual: 2, portAllocations: [], stageAllocations: [],
      drawnAt: new Date().toISOString(), drawnBy: "admin", rows: [row("X"), row("K")],
    } as SampleMasterData);
    await appendDistributionEvents(root, MONTH, [
      buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" }),
      buildAssignEvent({ xrayImageId: "K", assignedTo: "emp1", eventBy: "admin" }),
    ]);
    expect((await upsertItemAnswer(root, MONTH, "emp1", answer("X", "emp1"))).ok).toBe(true);
    const fold = async () => {
      const sample = await loadSampleMaster(root, MONTH);
      return new Map(deriveCurrentDistribution(await loadDistributionLog(root, MONTH), sample!.rows).entries.map((e) => [e.xrayImageId, e]));
    };
    const replaced = await executeReplacement({
      directoryHandle: root, monthFolderName: MONTH, deadEntry: (await fold()).get("X")!,
      replacementRow: row("Y"), reason: "r", eventBy: "sup1",
    });
    expect(replaced.ok).toBe(true);

    const first = await applyAnswerRelink(root, MONTH, "admin");
    expect(first.ok && first.restored.map((c) => c.xrayImageId)).toEqual(["X"]);
    const entries = await fold();
    expect(entries.get("X")).toMatchObject({ status: "pending", assignedTo: "emp1" });
    expect(entries.get("Y")).toMatchObject({ status: "replaced", replacedById: "X" });
    expect(liveSampleRows(await loadSampleMaster(root, MONTH)).map((r) => r.xrayImageId)).toEqual(["X", "K"]);

    const before = (await loadDistributionLog(root, MONTH)).events.length;
    const second = await applyAnswerRelink(root, MONTH, "admin");
    expect(second.ok && second.restored).toEqual([]);
    expect((await loadDistributionLog(root, MONTH)).events.length).toBe(before);
  });

  it("refuses a closed month and writes nothing", async () => {
    const root = createMemoryDirectory("closed") as DirectoryHandleLike;
    await seedTransferredAfterAnswer(root);
    const monthDir = await getPopulationMonthDir(root, MONTH, true);
    const manifest: MonthManifestData = {
      monthFolderName: MONTH, month: 5, year: 2026, processedAt: new Date().toISOString(), processedBy: "admin",
      riskFileName: null, biFileName: null, certScanUsed: false, templateVersion: null, rngSeed: null,
      totalRawRows: 0, totalProcessedRows: 2, status: "distributed",
    };
    await safeWriteJson(monthDir, "month.manifest.json", manifest);
    expect((await closeMonth(root, MONTH, "admin")).ok).toBe(true);
    const before = (await loadDistributionLog(root, MONTH)).events.length;

    const result = await applyAnswerRelink(root, MONTH, "admin");
    expect(result.ok).toBe(false);
    expect((await loadDistributionLog(root, MONTH)).events.length).toBe(before);
  });
});
