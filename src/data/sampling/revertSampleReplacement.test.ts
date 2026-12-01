// The sample half of undoing an approved replacement (v163.0): the original
// becomes live again and the replacement is retired, with every count back to
// what it was before the replacement.
import { describe, expect, test } from "vitest";
import { createMemoryDirectory } from "../storage/memoryDirectory";
import { makeRow } from "../reporting/reportTestFixtures";
import type { SampleMasterData } from "./sampleTypes";
import { appendSampleRow, liveSampleRows, loadSampleMaster, revertSampleReplacements, saveSampleMaster } from "./sampleStorage";

const MONTH = "5-may-2026";

function drawn(): SampleMasterData {
  return {
    rngSeed: "seed-1", totalRequested: 2, totalActual: 2, certScanRequested: 0, nonCertScanRequested: 2,
    certScanActual: 0, nonCertScanActual: 2,
    portAllocations: [{
      portName: "بري", populationSize: 10, certScanCount: 0, nonCertScanCount: 10, allocatedQuota: 2,
      certScanQuota: 0, nonCertScanQuota: 2, actualCertScanDrawn: 0, actualNonCertScanDrawn: 2, actualTotalDrawn: 2,
    }],
    stageAllocations: [{
      stageKey: "second", stageLabel: "المستوى الثاني", populationSize: 10, targetQuota: 2,
      actualDrawn: 2, certScanDrawn: 0, nonCertScanDrawn: 2,
    }],
    drawnAt: "2026-05-02T00:00:00.000Z", drawnBy: "admin",
    rows: [makeRow("X", "بري", { stage: "SECOND_STAG" }), makeRow("K", "بري", { stage: "SECOND_STAG" })],
  };
}

const counts = (s: SampleMasterData | null) => ({
  totalActual: s?.totalActual, certScanActual: s?.certScanActual, nonCertScanActual: s?.nonCertScanActual,
  portAllocations: s?.portAllocations, stageAllocations: s?.stageAllocations,
});

describe("revertSampleReplacements", () => {
  test("un-retires the original, retires the replacement, and restores every count", async () => {
    const dir = createMemoryDirectory();
    await saveSampleMaster(dir, MONTH, drawn());
    const before = counts(await loadSampleMaster(dir, MONTH));
    expect((await appendSampleRow(dir, MONTH, makeRow("Y", "جوي", { certScanStatus: "Certscan" }), undefined, "X")).ok).toBe(true);

    const result = await revertSampleReplacements(dir, MONTH, [{ originalId: "X", replacementId: "Y" }]);
    expect(result.ok).toBe(true);
    const after = await loadSampleMaster(dir, MONTH);
    expect(after?.replacedRowIds).toEqual(["Y"]);
    expect(liveSampleRows(after).map((r) => r.xrayImageId)).toEqual(["X", "K"]);
    expect(counts(after)).toEqual(before);
  });

  test("is idempotent, and skips a pair the sample does not show as replaced", async () => {
    const dir = createMemoryDirectory();
    await saveSampleMaster(dir, MONTH, drawn());
    await appendSampleRow(dir, MONTH, makeRow("Y", "بري"), undefined, "X");
    await revertSampleReplacements(dir, MONTH, [{ originalId: "X", replacementId: "Y" }]);
    const once = await loadSampleMaster(dir, MONTH);

    await revertSampleReplacements(dir, MONTH, [{ originalId: "X", replacementId: "Y" }, { originalId: "K", replacementId: "Y" }]);
    const twice = await loadSampleMaster(dir, MONTH);
    expect(twice?.revision).toBe(once?.revision);
    expect(twice?.replacedRowIds).toEqual(["Y"]);
  });
});
