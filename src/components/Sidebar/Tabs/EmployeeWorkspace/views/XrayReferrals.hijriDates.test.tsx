/* @vitest-environment jsdom */
// Owner request (2026-12-02): an employee flips every case's X-ray image date
// (and the declaration date) between Gregorian and Hijri with one switch, and
// sees the customs declaration number/date in the default queue columns.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../../workers/populationQueryWorker?worker&inline", async () => {
  const { createPopulationQueryWorkerStubClass } = await import(
    "../../Population/populationQueryWorkerTestStub"
  );
  return { default: createPopulationQueryWorkerStubClass() };
});

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { createMemoryDirectory } from "../../../../../data/storage/memoryDirectory";
import { clearSession, writeSession } from "../../../../../auth/authSession";
import { createEmptyUserManagementState, writeUserManagementState } from "../../../../../auth/userManagement";
import { invalidateMonthLockCache } from "../../../../../data/population/monthLock";
import { setReadOnlyMode } from "../../../../../data/storage/readOnlyMode";
import { resetBootProgress } from "../../../../../data/workspace/bootProgress";
import { saveSampleMaster } from "../../../../../data/sampling/sampleStorage";
import { appendDistributionEvents } from "../../../../../data/distribution/distributionStorage";
import { buildAssignEvent } from "../../../../../data/distribution/distributionLog";
import { makePopulationRow, makeSampleMaster } from "../../../../../data/population/populationTestFixtures";
import { __resetHijriDatesCacheForTests } from "../../../../../data/preferences/hijriDateStore";
import type { DirectoryHandleLike } from "../../../../../data/storage/fileSystemAccess";
import { XRAY_REFERRALS_TEST_MONTH, ResizeObserverStub, renderXrayReferrals } from "./XrayReferrals.testSupport";

vi.mock("../../../../../data/month/useGlobalMonth", () => ({
  useGlobalMonth: () => ({
    months: [{ month: 5, year: 2026, folderName: XRAY_REFERRALS_TEST_MONTH }],
    selection: { kind: "existing", month: 5, year: 2026, folderName: XRAY_REFERRALS_TEST_MONTH },
    isSelectedMonthClosed: false,
    setSelectedMonth: () => true,
    startNewMonth: () => true,
    refreshMonths: async () => {},
    registerMonthChangeGuard: () => () => {},
  }),
}));

vi.mock("../../../../../data/workspace/useWorkspace", () => ({
  useWorkspace: () => ({ directoryHandle: {}, status: "ready" }),
}));

async function seedDatedCases(root: DirectoryHandleLike): Promise<void> {
  const rows = [
    { ...makePopulationRow("IMG-001"), xrayEntryDate: "2026-05-03", declarationNumber: "DEC-77", declarationDate: "2026-02-18" },
    { ...makePopulationRow("IMG-002"), xrayEntryDate: "2026-05-04", declarationNumber: "DEC-78", declarationDate: null },
  ];
  const sampled = await saveSampleMaster(root, XRAY_REFERRALS_TEST_MONTH, makeSampleMaster(rows));
  if (!sampled.ok) throw new Error(sampled.error);
  const assigned = await appendDistributionEvents(root, XRAY_REFERRALS_TEST_MONTH, rows.map((row) =>
    buildAssignEvent({ xrayImageId: row.xrayImageId, assignedTo: "emp-a", eventBy: "admin" })
  ));
  if (!assigned.ok) throw new Error(assigned.error);
}

function queueRow(xrayImageId: string): HTMLElement {
  const cell = screen.getAllByText(xrayImageId).find((el) => el.closest("tr"));
  if (!cell) throw new Error(`no queue row for ${xrayImageId}`);
  return cell.closest("tr") as HTMLElement;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  setReadOnlyMode(false);
  invalidateMonthLockCache();
  localStorage.clear();
  __resetHijriDatesCacheForTests();
  writeSession({ role: "employee", username: "emp-a", loginAt: new Date().toISOString() });
  writeUserManagementState(createEmptyUserManagementState(), false);
});

afterEach(() => {
  cleanup();
  clearSession();
  vi.unstubAllGlobals();
  resetBootProgress();
});

describe("XrayReferrals — Hijri date switch", () => {
  it("shows the customs declaration number and date in the default columns", async () => {
    const root = createMemoryDirectory("root");
    await seedDatedCases(root);
    renderXrayReferrals(root);
    await waitFor(() => expect(queueRow("IMG-001")).toBeTruthy());

    expect(screen.getAllByRole("columnheader").map((h) => h.textContent ?? "").join("|")).toMatch(/رقم البيان.*تاريخ البيان/);
    expect(within(queueRow("IMG-001")).getByText("DEC-77")).toBeTruthy();
  });

  it("converts the image date and declaration date of every case to Hijri, and back", async () => {
    const root = createMemoryDirectory("root");
    await seedDatedCases(root);
    renderXrayReferrals(root);
    await waitFor(() => expect(queueRow("IMG-001")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "هجري" }));

    expect(within(queueRow("IMG-001")).getByText("16\u200f/11\u200f/1447 هـ")).toBeTruthy();
    expect(within(queueRow("IMG-001")).getByText("01\u200f/09\u200f/1447 هـ")).toBeTruthy();
    expect(within(queueRow("IMG-002")).getByText("17\u200f/11\u200f/1447 هـ")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "ميلادي" }));
    expect(within(queueRow("IMG-001")).queryByText("16\u200f/11\u200f/1447 هـ")).toBeNull();
  });
});
