import { beforeEach, describe, expect, it } from "vitest";
import { clearSimulatedFaults, createMemoryDirectory, setSimulatedFaults } from "../storage/memoryDirectory";
import { __resetAppendOnlyEventLogMemosForTests } from "../storage/appendOnlyEventLog";
import { __clearWorkspaceDirCacheForTests, invalidateAnswerEventsLayout } from "../workspace/workspacePaths";
import { __clearAnswerEventsCacheForTests, loadAllEmployeeFiles, loadEmployeeAnswers, upsertItemAnswer } from "./answerStorage";
import { __pinNewAnswerMonthsToV1ForTests } from "./v2/answerEventsLayout";
import type { ItemAnswer } from "./answerTypes";

// The owner's recurring report: an employee's answers are green on their own
// screen and blank on every other machine. One cause is a segment the reader's
// machine can list but not open: it used to come back as "no answers", which
// the oversight views render as "not inspected". The read must say so instead.

const MONTH = "5-may-2026";

function submitted(id: string, by: string): ItemAnswer {
  return {
    xrayImageId: id,
    templateId: "t",
    templateVersion: 1,
    answers: [{ fieldId: "f", value: "x" }],
    lastSavedAt: "2026-05-02T00:00:00.000Z",
    submittedAt: "2026-05-02T00:00:00.000Z",
    answeredBy: by,
    status: "submitted",
  };
}

function freshReader(): void {
  __clearWorkspaceDirCacheForTests();
  invalidateAnswerEventsLayout();
  __clearAnswerEventsCacheForTests();
  __resetAppendOnlyEventLogMemosForTests();
}

const UNREADABLE = [{ operation: "getFile", nameSuffix: ".ndjson", errorName: "NotReadableError", times: Number.POSITIVE_INFINITY }] as const;

for (const layout of ["v2", "v1"] as const) {
  describe(`unreadable answer segments are reported, not read as empty (${layout})`, () => {
    beforeEach(() => {
      freshReader();
      __pinNewAnswerMonthsToV1ForTests(layout === "v1");
    });

    it("a readable month reports no unreadable segments", async () => {
      const root = createMemoryDirectory("ok");
      expect((await upsertItemAnswer(root, MONTH, "emp1", submitted("A", "emp1"))).ok).toBe(true);
      freshReader();
      const file = await loadEmployeeAnswers(root, MONTH, "emp1");
      expect(file.items.map((item) => item.xrayImageId)).toEqual(["A"]);
      expect(file.unreadableSegments ?? []).toEqual([]);
    });

    it("loadEmployeeAnswers names the segment it could not open", async () => {
      const root = createMemoryDirectory("nr");
      await upsertItemAnswer(root, MONTH, "emp1", submitted("A", "emp1"));
      freshReader();
      setSimulatedFaults(root, [...UNREADABLE]);
      try {
        const file = await loadEmployeeAnswers(root, MONTH, "emp1");
        expect(file.items).toEqual([]);
        expect(file.unreadableSegments?.length).toBeGreaterThan(0);
      } finally {
        clearSimulatedFaults(root);
      }
    }, 60_000);

    it("the oversight fan-out flags the employee whose segment could not be opened", async () => {
      const root = createMemoryDirectory("fan");
      await upsertItemAnswer(root, MONTH, "emp1", submitted("A", "emp1"));
      freshReader();
      setSimulatedFaults(root, [...UNREADABLE]);
      try {
        const files = await loadAllEmployeeFiles(root, MONTH);
        const emp1 = files.find((file) => file.username === "emp1");
        expect(emp1?.unreadableSegments?.length).toBeGreaterThan(0);
      } finally {
        clearSimulatedFaults(root);
      }
    }, 60_000);
  });
}
