/* @vitest-environment jsdom */
// Owner request (2026-12-02): the inspection form shows the case's X-ray image
// date and customs declaration, following the «هجري / ميلادي» switch.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { PanelHeader } from "./PanelHeader";
import type { DistributionEntry } from "../../data/distribution/distributionTypes";
import { __resetHijriDatesCacheForTests, setHijriDates } from "../../data/preferences/hijriDateStore";

function makeEntry(row: Partial<DistributionEntry["row"]>): DistributionEntry {
  return {
    xrayImageId: "IMG-001",
    assignedTo: "emp1",
    status: "pending",
    replacedById: null,
    lastEventAt: "2026-08-01T00:00:00.000Z",
    row: {
      stage: "1", portName: "ميناء جدة", xrayEntryDate: "2026-05-03", plateOrContainerNumber: null,
      xrayLevelOneResult: "سليمة", xrayLevelTwoResult: "سليمة", certScanStatus: "Certscan",
      declarationNumber: "DEC-77", declarationDate: "2026-02-18", chassisNumber: null, movementType: null,
      portCode: null, portType: null, targetedByRiskEngine: null, riskMessage: null,
      biEnrichmentStatus: "BI Not Provided", reportNumber: null,
      ...row,
    },
  } as DistributionEntry;
}

function renderHeader(entry: DistributionEntry) {
  return render(<PanelHeader entry={entry} savedAnswer={null} onClose={() => {}} requiredTotal={0} requiredFilled={0} />);
}

describe("PanelHeader — case dates and declaration", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetHijriDatesCacheForTests();
  });
  afterEach(cleanup);

  it("shows the image date, declaration number and declaration date", () => {
    renderHeader(makeEntry({}));
    const line = screen.getByTestId("ip-case-dates").textContent ?? "";
    expect(line).toContain("رقم البيان: DEC-77");
    expect(line).toContain("تاريخ الصورة:");
    expect(line).toContain("تاريخ البيان:");
  });

  it("follows the Hijri switch", () => {
    renderHeader(makeEntry({}));
    act(() => setHijriDates(true));
    const line = screen.getByTestId("ip-case-dates").textContent ?? "";
    expect(line).toContain("تاريخ الصورة: 16\u200f/11\u200f/1447 هـ");
    expect(line).toContain("تاريخ البيان: 01\u200f/09\u200f/1447 هـ");
  });

  it("omits missing parts and the whole line when nothing is known", () => {
    renderHeader(makeEntry({ xrayEntryDate: null, declarationNumber: null, declarationDate: null }));
    expect(screen.queryByTestId("ip-case-dates")).toBeNull();
  });
});
