// The «أولوية قصوى» reader must FAIL on an unreadable store: folding it into
// [] would read as "no cases left" and release the held employee on one
// transient share error. The ordinary view reader stays fail-soft.
import { describe, expect, it, vi } from "vitest";

vi.mock("../sampling/sampleStorage", () => ({
  loadSampleMaster: vi.fn(async () => {
    throw new Error("NotReadableError");
  }),
}));
vi.mock("./adhocImportStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adhocImportStorage")>()),
  loadAdhocImportIndex: vi.fn(async () => [
    { importId: "adh-1", fileName: "f.xlsx", assignedRows: 3, linkedMonths: [] },
  ]),
}));

import { createMemoryDirectory } from "../storage/memoryDirectory";
import { loadAdhocEntriesForEmployeeView, loadAdhocEntriesForImports } from "./adhocImportEmployeeView";

describe("reading an unreadable ad-hoc store", () => {
  it("rejects for the priority hold", async () => {
    await expect(loadAdhocEntriesForImports(createMemoryDirectory(), "emp", false, ["adh-1"])).rejects.toThrow(
      "NotReadableError"
    );
  });

  it("degrades to no rows for the ordinary queue", async () => {
    await expect(loadAdhocEntriesForEmployeeView(createMemoryDirectory(), "emp", false)).resolves.toEqual([]);
  });
});
