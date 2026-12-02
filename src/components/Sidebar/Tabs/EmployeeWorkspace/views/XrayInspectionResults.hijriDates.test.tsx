/* @vitest-environment jsdom */
// Owner request (2026-12-02): «نتائج فحص الأشعة» carries the same «هجري / ميلادي»
// switch as the referral queue, and shows the customs declaration by default.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryDirectory } from "../../../../../data/storage/memoryDirectory";
import type { DirectoryHandleLike } from "../../../../../data/storage/fileSystemAccess";
import { clearSession, writeSession } from "../../../../../auth/authSession";
import {
  createEmptyUserManagementState,
  writeUserManagementState,
} from "../../../../../auth/userManagement";
import { saveSampleMaster } from "../../../../../data/sampling/sampleStorage";
import type { SampleMasterData } from "../../../../../data/sampling/sampleTypes";
import { appendDistributionEvents } from "../../../../../data/distribution/distributionStorage";
import { buildAssignEvent } from "../../../../../data/distribution/distributionLog";
import { __resetHijriDatesCacheForTests } from "../../../../../data/preferences/hijriDateStore";
import type { PreparedPopulationRow } from "../../../../../data/population/populationTypes";
import { makeRow } from "../../../../../data/reporting/reportTestFixtures";
import XrayInspectionResults from "./XrayInspectionResults";

const MONTH = "5-may-2026";

vi.mock("../../../../../data/month/useGlobalMonth", () => ({
  useGlobalMonth: () => ({
    months: [{ month: 5, year: 2026, folderName: MONTH }],
    selection: { kind: "existing", month: 5, year: 2026, folderName: MONTH },
    isSelectedMonthClosed: false,
    setSelectedMonth: () => true,
    startNewMonth: () => true,
    refreshMonths: async () => {},
    registerMonthChangeGuard: () => () => {},
  }),
}));

vi.mock("../../../../../data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: {} as DirectoryHandleLike, status: "ready" }),
}));

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  localStorage.clear();
  __resetHijriDatesCacheForTests();
});

afterEach(() => {
  cleanup();
  clearSession();
  vi.unstubAllGlobals();
});

function makeSample(rows: PreparedPopulationRow[]): SampleMasterData {
  return {
    rngSeed: "seed",
    totalRequested: rows.length,
    totalActual: rows.length,
    certScanRequested: 0,
    nonCertScanRequested: rows.length,
    certScanActual: 0,
    nonCertScanActual: rows.length,
    portAllocations: [],
    stageAllocations: [],
    drawnAt: "2026-05-02T00:00:00.000Z",
    drawnBy: "admin",
    rows,
  };
}

function resultRow(xrayImageId: string): HTMLElement {
  const cell = screen.getAllByText(xrayImageId).find((el) => el.closest("tr"));
  if (!cell) throw new Error(`no result row for ${xrayImageId}`);
  return cell.closest("tr") as HTMLElement;
}

describe("XrayInspectionResults — Hijri date switch", () => {
  it("shows the declaration and converts the case dates to Hijri on demand", async () => {
    writeSession({ role: "supervisor", username: "sup-1", loginAt: new Date().toISOString() });
    writeUserManagementState(createEmptyUserManagementState(), false);
    const root = createMemoryDirectory("root");
    await saveSampleMaster(root, MONTH, makeSample([
      makeRow("IMG-H1", "بري", { xrayEntryDate: "2026-05-03", declarationNumber: "DEC-77", declarationDate: "2026-02-18" }),
    ]));
    const assigned = await appendDistributionEvents(root, MONTH, [
      buildAssignEvent({ xrayImageId: "IMG-H1", assignedTo: "emp-1", eventBy: "admin" }),
    ]);
    if (!assigned.ok) throw new Error(`seed assign failed: ${assigned.error}`);

    render(<XrayInspectionResults directoryHandle={root} initialTab="results" />);
    await waitFor(() => expect(resultRow("IMG-H1")).toBeTruthy());
    expect(within(resultRow("IMG-H1")).getByText("DEC-77")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "هجري" }));

    expect(within(resultRow("IMG-H1")).getByText("16\u200f/11\u200f/1447 هـ")).toBeTruthy();
    expect(within(resultRow("IMG-H1")).getByText("01\u200f/09\u200f/1447 هـ")).toBeTruthy();
  });
});
