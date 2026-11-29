// Field report 2026-11-29: an employee files a transfer (إحالة) or replacement
// request, then answers the case themselves. Approving it moved the case to the
// colleague (or retired it) while the answer stayed under the requester, so the
// finished work showed as not inspected for everyone. Approval must refuse and
// name the answered cases instead.
import { beforeEach, describe, expect, it } from "vitest";

import { createMemoryDirectory } from "../storage/memoryDirectory";
import type { DirectoryHandleLike } from "../storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../population/populationTypes";
import { invalidateMonthLockCache } from "../population/monthLock";
import { saveSampleMaster } from "../sampling/sampleStorage";
import type { SampleMasterData } from "../sampling/sampleTypes";
import { appendDistributionEvents, loadDistributionLog } from "../distribution/distributionStorage";
import { buildAssignEvent } from "../distribution/distributionLog";
import { __clearAnswerEventsCacheForTests, upsertItemAnswer } from "../answers/answerStorage";
import type { ItemAnswer } from "../answers/answerTypes";
import { appendReferralRequest, appendReplacementRequest, loadReferralLog, loadReplacementLog } from "./referralStorage";
import { approveReferral, approveReplacement } from "./approveReferral";

const MONTH = "5-May-2026";

function row(id: string): PreparedPopulationRow {
  return { xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" } as unknown as PreparedPopulationRow;
}

function sample(rows: PreparedPopulationRow[]): SampleMasterData {
  return {
    rngSeed: "seed", totalRequested: rows.length, totalActual: rows.length,
    certScanRequested: 0, nonCertScanRequested: 0, certScanActual: 0, nonCertScanActual: rows.length,
    portAllocations: [], stageAllocations: [], drawnAt: new Date().toISOString(), drawnBy: "admin", rows,
  };
}

function submitted(id: string): ItemAnswer {
  return {
    xrayImageId: id, templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
    lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z",
    answeredBy: "emp1", status: "submitted",
  };
}

async function seed(root: DirectoryHandleLike): Promise<void> {
  await saveSampleMaster(root, MONTH, sample([row("A1"), row("A2")]));
  await appendDistributionEvents(root, MONTH, [
    buildAssignEvent({ xrayImageId: "A1", assignedTo: "emp1", eventBy: "admin" }),
    buildAssignEvent({ xrayImageId: "A2", assignedTo: "emp1", eventBy: "admin" }),
  ]);
}

beforeEach(() => {
  invalidateMonthLockCache();
  __clearAnswerEventsCacheForTests();
});

describe("approving a transfer of a case the requester already answered", () => {
  it("referral: refuses, names the answered case, emits nothing and leaves the request pending", async () => {
    const root = createMemoryDirectory("ref") as DirectoryHandleLike;
    await seed(root);
    await appendReferralRequest(root, MONTH, {
      requestId: "req-1", monthFolderName: MONTH, fromEmployee: "emp1", toEmployee: "emp2",
      xrayImageIds: ["A1", "A2"], reason: "ضغط عمل", requestedAt: new Date().toISOString(),
      requestedBy: "emp1", status: "pending",
    });
    expect((await upsertItemAnswer(root, MONTH, "emp1", submitted("A1"))).ok).toBe(true);

    const result = await approveReferral({ directoryHandle: root, monthFolderName: MONTH, requestId: "req-1", reviewedBy: "sup1" });

    expect(result).toEqual({ ok: false, code: "already-answered", answeredIds: ["A1"] });
    expect((await loadDistributionLog(root, MONTH)).events.filter((e) => e.eventType === "reassigned")).toHaveLength(0);
    expect((await loadReferralLog(root, MONTH)).requests[0]!.status).toBe("pending");
  });

  it("replacement: refuses to retire a case the requester already answered", async () => {
    const root = createMemoryDirectory("rep") as DirectoryHandleLike;
    await seed(root);
    await appendReplacementRequest(root, MONTH, {
      requestId: "rep-1", monthFolderName: MONTH, employeeUsername: "emp1", originalXrayImageId: "A1",
      replacementXrayImageId: "C1", reason: "الصورة غير صالحة", requestedAt: new Date().toISOString(),
      requestedBy: "emp1", status: "pending", replacementRowData: row("C1") as unknown as Record<string, unknown>,
    });
    expect((await upsertItemAnswer(root, MONTH, "emp1", submitted("A1"))).ok).toBe(true);

    const result = await approveReplacement({ directoryHandle: root, monthFolderName: MONTH, requestId: "rep-1", reviewedBy: "sup1" });

    expect(result).toEqual({ ok: false, code: "already-answered", answeredIds: ["A1"] });
    expect((await loadReplacementLog(root, MONTH)).requests[0]!.status).toBe("pending");
  });
});
