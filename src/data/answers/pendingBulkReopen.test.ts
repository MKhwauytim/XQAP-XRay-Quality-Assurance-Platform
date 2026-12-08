import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDirectory } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../population/populationTypes";
import type { TemplateSchema } from "../templates/templateTypes";
import { invalidateMonthLockCache } from "../population/monthLock";
import { saveSampleMaster, loadSampleMaster } from "../sampling/sampleStorage";
import type { SampleMasterData } from "../sampling/sampleTypes";
import { appendDistributionEvents, loadOrDeriveDistributionCurrentForRead } from "../distribution/distributionStorage";
import { buildAssignEvent, buildCompletedEvent } from "../distribution/distributionLog";
import { readWorkspaceActions } from "../audit/actionLog";
import { upsertItemAnswer, loadEmployeeAnswers, reopenItemAnswer } from "./answerStorage";
import { reopenSubmittedAnswersBatch } from "./reopenAnswersBatch";
import type { ItemAnswer } from "./answerTypes";
import { bulkReopenPendingItems } from "./pendingBulkReopen";

const MONTH = "5-May-2026";
const HAS_IMAGE_FIELD_ID = "hasImage";

const TEMPLATE: TemplateSchema = {
  templateId: "t1",
  templateName: "نموذج",
  version: 1,
  fields: [
    { fieldId: HAS_IMAGE_FIELD_ID, label: "هل يوجد صورة", type: "select", options: ["نعم", "لا"], required: true },
  ],
} as unknown as TemplateSchema;

function makeRow(id: string): PreparedPopulationRow {
  return {
    xrayImageId: id,
    portName: "بري",
    certScanStatus: "NonCertscan",
    stage: null,
    xrayEntryDate: null,
    portCode: null,
    portType: null,
    declarationNumber: null,
    declarationDate: null,
    plateOrContainerNumber: null,
    chassisNumber: null,
    xrayLevelOneResult: "سليمة",
    xrayLevelTwoResult: "سليمة",
    movementType: "LAND",
    reportNumber: null,
    targetedByRiskEngine: null,
    riskMessage: null,
    levelOneEmployee: null,
    levelTwoEmployee: null,
    otherResults: {
      manual: { result: null, code: null, employeeId: null },
      opposite: { result: null, code: null, employeeId: null },
      liveMeans: { result: null, code: null, employeeId: null },
    },
    notes: null,
    certScanSnippet: null,
    originalCertScanSnippet: null,
    biEnrichmentStatus: "BI Not Provided",
    biMatched: false,
    biFilledFields: [],
    sourceSheetName: "بري",
    sourceRowNumber: 1,
  };
}

function makeSample(rows: PreparedPopulationRow[]): SampleMasterData {
  return {
    rngSeed: "seed",
    totalRequested: rows.length,
    totalActual: rows.length,
    certScanRequested: 0,
    nonCertScanRequested: 0,
    certScanActual: 0,
    nonCertScanActual: rows.length,
    portAllocations: [],
    stageAllocations: [],
    drawnAt: new Date().toISOString(),
    drawnBy: "admin",
    rows,
  };
}

function noImageAnswer(id: string, assignedTo: string): ItemAnswer {
  return {
    xrayImageId: id,
    templateId: "t1",
    templateVersion: 1,
    answers: [{ fieldId: HAS_IMAGE_FIELD_ID, value: "لا" }],
    lastSavedAt: "2026-05-01T00:00:00.000Z",
    submittedAt: "2026-05-01T00:00:00.000Z",
    answeredBy: assignedTo,
    status: "submitted",
  };
}

function normalAnswer(id: string, assignedTo: string): ItemAnswer {
  return {
    xrayImageId: id,
    templateId: "t1",
    templateVersion: 1,
    answers: [{ fieldId: HAS_IMAGE_FIELD_ID, value: "نعم" }],
    lastSavedAt: "2026-05-01T00:00:00.000Z",
    submittedAt: "2026-05-01T00:00:00.000Z",
    answeredBy: assignedTo,
    status: "submitted",
  };
}

/**
 * Three distributed rows: A1/A2 are معلقة — assigned but NOT completed in
 * distribution (a real "لا يوجد صورة" submission never emits a "completed"
 * distribution event; see XrayReferrals.handleSave / reopenAnswer.ts's own
 * comment on this), with a submitted no-image answer. A3 IS a real
 * completion (assigned + completed event + a normal submitted answer), and
 * must never be touched by the bulk reopen.
 */
async function seed(root: DirectoryHandleLike): Promise<void> {
  const rows = [makeRow("A1"), makeRow("A2"), makeRow("A3")];
  await saveSampleMaster(root, MONTH, makeSample(rows));
  await appendDistributionEvents(root, MONTH, [
    buildAssignEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "A2", assignedTo: "emp1", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "A3", assignedTo: "emp1", eventBy: "admin" }),
    buildCompletedEvent({ xrayImageId: "A3", assignedTo: "emp1", eventBy: "emp1" }),
  ]);
  await upsertItemAnswer(root, MONTH, "emp1", noImageAnswer("A1", "emp1"));
  await upsertItemAnswer(root, MONTH, "emp1", noImageAnswer("A2", "emp1"));
  await upsertItemAnswer(root, MONTH, "emp1", normalAnswer("A3", "emp1"));
}

describe("bulkReopenPendingItems", () => {
  beforeEach(() => {
    invalidateMonthLockCache();
  });

  it("reopens only currently-معلقة items, leaves a real completion untouched, and logs per-id audit entries", async () => {
    const root = createMemoryDirectory("root") as DirectoryHandleLike;
    await seed(root);

    const sample = await loadSampleMaster(root, MONTH);
    const current = await loadOrDeriveDistributionCurrentForRead(root, MONTH, sample!.rows);
    const answersFile = await loadEmployeeAnswers(root, MONTH, "emp1");
    const answersMap = new Map(answersFile.items.map((item) => [`${item.xrayImageId}::emp1`, item]));

    const result = await bulkReopenPendingItems({
      directoryHandle: root,
      monthFolderName: MONTH,
      entries: current!.entries,
      answersMap,
      template: TEMPLATE,
      reopenedBy: "sup1",
      reopenedByRole: "supervisor",
      reason: "تصحيح جماعي",
    });

    expect(result.attempted).toBe(2);
    expect(result.succeeded).toBe(2);
    expect(result.failed).toEqual([]);

    const after = await loadEmployeeAnswers(root, MONTH, "emp1");
    const byId = new Map(after.items.map((item) => [item.xrayImageId, item]));
    expect(byId.get("A1")!.status).toBe("draft");
    expect(byId.get("A2")!.status).toBe("draft");
    // The real completion (has an image) must be untouched.
    expect(byId.get("A3")!.status).toBe("submitted");

    // One summary entry per run, not two read-modify-writes of the audit file per
    // case (part of why ~1,000 cases took hours, field report 2026-12-08).
    const actions = await readWorkspaceActions(root);
    const bulkEntries = actions.filter((a) => a.action === "pending-bulk-reopened");
    expect(bulkEntries).toHaveLength(1);
    expect(bulkEntries[0]!.details).toMatchObject({ attempted: 2, reopened: 2, failed: 0 });
    const reopenedEntries = actions.filter((a) => a.action === "answer-reopened");
    expect(reopenedEntries).toHaveLength(1);
    expect(reopenedEntries[0]!.details).toMatchObject({ kind: "bulk", requested: 2, reopened: 2 });
  });

  it("reopens each case in its own folder (an exceptional case lives in its ad-hoc store)", async () => {
    const root = createMemoryDirectory("root") as DirectoryHandleLike;
    const ADHOC = "adhoc-imp1";
    await saveSampleMaster(root, ADHOC, makeSample([makeRow("ADHOC-imp1-X1")]));
    await appendDistributionEvents(root, ADHOC, [buildAssignEvent({ xrayImageId: "ADHOC-imp1-X1", assignedTo: "emp1", eventBy: "admin" })]);
    await upsertItemAnswer(root, ADHOC, "emp1", noImageAnswer("ADHOC-imp1-X1", "emp1"));
    const entries = [{ xrayImageId: "ADHOC-imp1-X1", assignedTo: "emp1", status: "pending" }] as never;
    const answersMap = new Map([["ADHOC-imp1-X1::emp1", noImageAnswer("ADHOC-imp1-X1", "emp1")]]);

    const result = await bulkReopenPendingItems({
      directoryHandle: root, monthFolderName: MONTH, entries, answersMap, template: TEMPLATE,
      folderForEntry: () => ADHOC, reopenedBy: "sup1", reopenedByRole: "supervisor", reason: "تصحيح",
    });

    expect(result).toMatchObject({ attempted: 1, succeeded: 1, failed: [] });
    expect((await loadEmployeeAnswers(root, ADHOC, "emp1")).items[0]!.status).toBe("draft");
  });

  it("reports progress and a re-run finishes a case whose distribution event an interrupted run never wrote", async () => {
    const root = createMemoryDirectory("root") as DirectoryHandleLike;
    const rows = [makeRow("B1")];
    await saveSampleMaster(root, MONTH, makeSample(rows));
    await appendDistributionEvents(root, MONTH, [
      buildAssignEvent({ xrayImageId: "B1", assignedTo: "emp1", eventBy: "admin" }),
      buildCompletedEvent({ xrayImageId: "B1", assignedTo: "emp1", eventBy: "emp1" }),
    ]);
    await upsertItemAnswer(root, MONTH, "emp1", noImageAnswer("B1", "emp1"));
    // The interrupted run: the answer flipped, the "reopened" event never landed.
    expect((await reopenItemAnswer(root, MONTH, "emp1", "B1", "sup1", "تصحيح")).ok).toBe(true);

    const progress: number[] = [];
    const result = await reopenSubmittedAnswersBatch({
      directoryHandle: root,
      cases: [{ monthFolderName: MONTH, employeeUsername: "emp1", xrayImageId: "B1" }],
      reopenedBy: "sup1", reopenedByRole: "supervisor", reason: "تصحيح",
      onProgress: ({ done }) => progress.push(done),
    });

    expect(result).toEqual({ reopened: [], alreadyOpen: ["B1"], failed: [] });
    expect(progress).toEqual([1]);
    const after = await loadOrDeriveDistributionCurrentForRead(root, MONTH, rows);
    expect(after!.entries.find((e) => e.xrayImageId === "B1")!.status).toBe("pending");
  });

  it("is a no-op when nothing is currently معلقة", async () => {
    const root = createMemoryDirectory("root") as DirectoryHandleLike;
    const rows = [makeRow("A1")];
    await saveSampleMaster(root, MONTH, makeSample(rows));
    await appendDistributionEvents(root, MONTH, [
      buildAssignEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "admin" }),
      buildCompletedEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "emp1" }),
    ]);
    await upsertItemAnswer(root, MONTH, "emp1", normalAnswer("A1", "emp1"));

    const current = await loadOrDeriveDistributionCurrentForRead(root, MONTH, rows);
    const answersFile = await loadEmployeeAnswers(root, MONTH, "emp1");
    const answersMap = new Map(answersFile.items.map((item) => [`${item.xrayImageId}::emp1`, item]));

    const result = await bulkReopenPendingItems({
      directoryHandle: root,
      monthFolderName: MONTH,
      entries: current!.entries,
      answersMap,
      template: TEMPLATE,
      reopenedBy: "sup1",
      reopenedByRole: "supervisor",
      reason: "لا يوجد",
    });
    expect(result).toEqual({ attempted: 0, succeeded: 0, failed: [] });
  });
});
