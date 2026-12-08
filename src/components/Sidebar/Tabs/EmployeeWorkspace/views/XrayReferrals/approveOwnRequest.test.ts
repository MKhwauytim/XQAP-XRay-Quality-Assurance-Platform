import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryDirectory } from "../../../../../../data/storage/memoryDirectory";
import type { DirectoryHandleLike } from "../../../../../../data/storage/fileSystemAccess";
import type { PreparedPopulationRow } from "../../../../../../data/population/populationTypes";
import { invalidateMonthLockCache } from "../../../../../../data/population/monthLock";
import { loadSampleMaster, saveSampleMaster } from "../../../../../../data/sampling/sampleStorage";
import type { SampleMasterData } from "../../../../../../data/sampling/sampleTypes";
import { appendDistributionEvents, loadDistributionLog } from "../../../../../../data/distribution/distributionStorage";
import { buildAssignEvent, deriveCurrentDistribution } from "../../../../../../data/distribution/distributionLog";
import { __clearAnswerEventsCacheForTests, upsertItemAnswer } from "../../../../../../data/answers/answerStorage";
import type { ItemAnswer } from "../../../../../../data/answers/answerTypes";
import { appendReferralRequest, loadReferralLog } from "../../../../../../data/referral/referralStorage";
import { approveOwnReferrals } from "./approveOwnRequest";

const MONTH = "5-May-2026";
const row = (id: string) => ({ xrayImageId: id, portName: "بري", certScanStatus: "NonCertscan" }) as unknown as PreparedPopulationRow;
const sample = (rows: PreparedPopulationRow[]): SampleMasterData => ({
  rngSeed: "seed", totalRequested: rows.length, totalActual: rows.length,
  certScanRequested: 0, nonCertScanRequested: 0, certScanActual: 0, nonCertScanActual: rows.length,
  portAllocations: [], stageAllocations: [], drawnAt: new Date().toISOString(), drawnBy: "admin", rows,
});

async function seed(root: DirectoryHandleLike, requestId: string): Promise<void> {
  await saveSampleMaster(root, MONTH, sample([row("A1"), row("A2")]));
  await appendDistributionEvents(root, MONTH, ["A1", "A2"].map((id) => buildAssignEvent({ xrayImageId: id, assignedTo: "emp1", eventBy: "admin" })));
  await appendReferralRequest(root, MONTH, {
    requestId, monthFolderName: MONTH, fromEmployee: "emp1", toEmployee: "emp2", xrayImageIds: ["A1", "A2"],
    reason: "ضغط عمل", requestedAt: new Date().toISOString(), requestedBy: "sup1", status: "pending",
  });
}

beforeEach(() => {
  invalidateMonthLockCache();
  __clearAnswerEventsCacheForTests();
});

describe("approveOwnReferrals (supervisor/admin skips the approval desk)", () => {
  it("moves the cases and records the request as approved", async () => {
    const root = createMemoryDirectory("direct") as DirectoryHandleLike;
    await seed(root, "req-d");

    const out = await approveOwnReferrals({
      directoryHandle: root, requests: [{ folder: MONTH, requestId: "req-d", fromEmployee: "emp1", xrayImageIds: ["A1", "A2"] }],
      toEmployee: "emp2", username: "sup1", role: "supervisor",
    });

    expect(out).toEqual({ approvedSamples: 2, firstError: null });
    const current = deriveCurrentDistribution(await loadDistributionLog(root, MONTH), (await loadSampleMaster(root, MONTH))!.rows);
    expect(current.entries.map((e) => e.assignedTo)).toEqual(["emp2", "emp2"]);
    expect((await loadReferralLog(root, MONTH)).requests[0]).toMatchObject({ status: "approved", reviewedBy: "sup1" });
  });

  it("leaves the request pending and reports why when the approval's own checks refuse it", async () => {
    const root = createMemoryDirectory("direct-refused") as DirectoryHandleLike;
    await seed(root, "req-r");
    const answered: ItemAnswer = {
      xrayImageId: "A1", templateId: "t", templateVersion: 1, answers: [{ fieldId: "f", value: "x" }],
      lastSavedAt: "2026-05-02T00:00:00.000Z", submittedAt: "2026-05-02T00:00:00.000Z", answeredBy: "emp1", status: "submitted",
    };
    expect((await upsertItemAnswer(root, MONTH, "emp1", answered)).ok).toBe(true);

    const out = await approveOwnReferrals({
      directoryHandle: root, requests: [{ folder: MONTH, requestId: "req-r", fromEmployee: "emp1", xrayImageIds: ["A1", "A2"] }],
      toEmployee: "emp2", username: "sup1", role: "supervisor",
    });

    expect(out.approvedSamples).toBe(0);
    expect(out.firstError).toContain("A1");
    expect((await loadReferralLog(root, MONTH)).requests[0]!.status).toBe("pending");
  });
});
