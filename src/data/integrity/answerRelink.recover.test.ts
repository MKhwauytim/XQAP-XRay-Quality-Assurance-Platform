// Answers stranded under a case's OLD id (field report 2026-12-06): a case
// moved from the exceptional cases («استثنائي») into the index sample gets its
// original id back (`ADHOC-{import}-X` → `X`), but an answer written while it
// was exceptional stays filed under the namespaced id in the ad-hoc store.
// Every view joins on the CURRENT id, so the work reads as missing. The repair
// copies that answer under the current id; the original stays where it is.
import { beforeEach, describe, expect, it } from "vitest";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../population/populationTypes";
import { invalidateMonthLockCache } from "../population/monthLock";
import { saveSampleMaster } from "../sampling/sampleStorage";
import type { SampleMasterData } from "../sampling/sampleTypes";
import { appendDistributionEvents } from "../distribution/distributionStorage";
import { buildAssignEvent } from "../distribution/distributionLog";
import type { DistributionEntry } from "../distribution/distributionTypes";
import { __clearAnswerEventsCacheForTests, loadEmployeeAnswers, upsertItemAnswer } from "../answers/answerStorage";
import type { EmployeeAnswerFile, ItemAnswer } from "../answers/answerTypes";
import { adhocMonthFolder, namespacedXrayImageId } from "../adhocImport/adhocImportModel";
import { applyAnswerRelink, planAnswerRelink, type StrayAnswer } from "./answerRelink";

const MONTH = "5-May-2026";
const IMPORT = "adh-3f8a1b2c-1111-4222-8333-944455556666";
const STORE = adhocMonthFolder(IMPORT);
const OLD = (id: string) => namespacedXrayImageId(IMPORT, id);

function row(id: string): PreparedPopulationRow {
  return { xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" } as unknown as PreparedPopulationRow;
}

function answer(id: string, by: string, opts: { status?: ItemAnswer["status"]; at?: string } = {}): ItemAnswer {
  const status = opts.status ?? "submitted";
  const at = opts.at ?? "2026-05-02T00:00:00.000Z";
  return {
    xrayImageId: id, templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
    lastSavedAt: at, submittedAt: status === "submitted" ? at : null, answeredBy: by, status,
  };
}

function entry(id: string, assignedTo: string, status: DistributionEntry["status"] = "pending"): DistributionEntry {
  return { xrayImageId: id, assignedTo, status, replacedById: null } as unknown as DistributionEntry;
}

function file(username: string, items: ItemAnswer[], unreadable = false): EmployeeAnswerFile {
  return { username, monthFolderName: MONTH, items, ...(unreadable ? { unreadableSegments: ["x.ndjson"] } : {}) };
}

function stray(item: ItemAnswer, folder = STORE): StrayAnswer {
  return { folder, owner: item.answeredBy, item };
}

describe("planAnswerRelink — answers stranded under the case's old id", () => {
  it("recovers the assignee's answer filed under the namespaced id", () => {
    const plan = planAnswerRelink([entry("X", "emp1")], [file("emp1", [])], [stray(answer(OLD("X"), "emp1"))]);
    expect(plan.recover).toEqual([
      { xrayImageId: "X", assignee: "emp1", sourceFolder: STORE, sourceId: OLD("X"), submittedAt: "2026-05-02T00:00:00.000Z" },
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it("recovers a completed case too: completing it never wrote the answer under its id", () => {
    const plan = planAnswerRelink([entry("X", "emp1", "completed")], [file("emp1", [])], [stray(answer(OLD("X"), "Emp1"))]);
    expect(plan.recover.map((c) => c.xrayImageId)).toEqual(["X"]);
  });

  it("treats identical copies (same save time) as one answer", () => {
    const strays = [stray(answer(OLD("X"), "emp1")), stray(answer(OLD("X"), "emp1"), MONTH)];
    expect(planAnswerRelink([entry("X", "emp1")], [file("emp1", [])], strays).recover).toHaveLength(1);
  });

  it("leaves a case alone that already has an answer under its own id", () => {
    const plan = planAnswerRelink([entry("X", "emp1")], [file("emp1", [answer("X", "emp1")])], [stray(answer(OLD("X"), "emp1"))]);
    expect(plan).toEqual({ relink: [], restore: [], recover: [], skipped: [] });
  });

  it("ignores drafts and other cases' answers", () => {
    const strays = [stray(answer(OLD("X"), "emp1", { status: "draft" })), stray(answer(OLD("Z"), "emp1"))];
    expect(planAnswerRelink([entry("X", "emp1")], [file("emp1", [])], strays)).toEqual({ relink: [], restore: [], recover: [], skipped: [] });
  });

  it.each([
    ["stray-multiple-copies", [stray(answer(OLD("X"), "emp1")), stray(answer(OLD("X"), "emp1", { at: "2026-05-03T00:00:00.000Z" }))], [file("emp1", [])]],
    ["stray-other-answerer", [stray(answer(OLD("X"), "emp2"))], [file("emp1", [])]],
    ["answers-unverifiable", [stray(answer(OLD("X"), "emp1"))], [file("emp1", [], true)]],
  ] as const)("skips with %s", (reason, strays, files) => {
    const plan = planAnswerRelink([entry("X", "emp1")], [...files], [...strays]);
    expect(plan.recover).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual([reason]);
  });

  it("reports a completed case that has no answer anywhere, and nothing for a pending one", () => {
    const plan = planAnswerRelink([entry("X", "emp1", "completed"), entry("Y", "emp1")], [file("emp1", [])], []);
    expect(plan.skipped).toEqual([{ xrayImageId: "X", currentAssignee: "emp1", answeredBy: [], reason: "completed-no-answer" }]);
  });
});

const SAMPLE_BASE = {
  rngSeed: "s", totalRequested: 1, totalActual: 1, certScanRequested: 0, nonCertScanRequested: 0,
  certScanActual: 0, nonCertScanActual: 1, portAllocations: [], stageAllocations: [],
  drawnAt: "2026-05-01T00:00:00.000Z", drawnBy: "admin",
};

/** X answered while exceptional, then moved into the index: the store no longer holds it. */
async function seedMovedAfterAnswer(root: DirectoryHandleLike, storeStillHoldsIt = false): Promise<void> {
  await saveSampleMaster(root, STORE, { ...SAMPLE_BASE, rows: storeStillHoldsIt ? [row(OLD("X"))] : [] } as SampleMasterData);
  expect((await upsertItemAnswer(root, STORE, "emp1", answer(OLD("X"), "emp1"))).ok).toBe(true);
  await saveSampleMaster(root, MONTH, { ...SAMPLE_BASE, rows: [row("X")] } as SampleMasterData);
  await appendDistributionEvents(root, MONTH, [buildAssignEvent({ xrayImageId: "X", assignedTo: "emp1", eventBy: "admin" })]);
}

describe("applyAnswerRelink — recovering stranded answers", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
    __clearAnswerEventsCacheForTests();
  });

  it("copies the answer under the case's current id, keeps the original, and does it once", async () => {
    const root = createMemoryDirectory("recover") as DirectoryHandleLike;
    await seedMovedAfterAnswer(root);

    const first = await applyAnswerRelink(root, MONTH, "admin");
    expect(first.ok && first.recovered.map((c) => c.xrayImageId)).toEqual(["X"]);

    const restored = (await loadEmployeeAnswers(root, MONTH, "emp1")).items.find((i) => i.xrayImageId === "X");
    expect(restored).toMatchObject({
      status: "submitted", answeredBy: "emp1", submittedAt: "2026-05-02T00:00:00.000Z", answers: [{ fieldId: "f", value: "x" }],
    });
    expect((await loadEmployeeAnswers(root, STORE, "emp1")).items.map((i) => i.xrayImageId)).toEqual([OLD("X")]);

    const second = await applyAnswerRelink(root, MONTH, "admin");
    expect(second.ok && second.recovered).toEqual([]);
  });

  it("does not copy from a store where the case is still live: that is a real exceptional case, not a stranded answer", async () => {
    const root = createMemoryDirectory("recover-live") as DirectoryHandleLike;
    await seedMovedAfterAnswer(root, true);

    const result = await applyAnswerRelink(root, MONTH, "admin");
    expect(result.ok && result.recovered).toEqual([]);
    expect((await loadEmployeeAnswers(root, MONTH, "emp1")).items).toEqual([]);
  });
});
