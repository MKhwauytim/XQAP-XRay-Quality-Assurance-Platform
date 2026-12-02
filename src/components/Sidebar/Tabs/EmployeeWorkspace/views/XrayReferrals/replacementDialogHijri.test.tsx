/* @vitest-environment jsdom */
// The replacement picker lists candidate cases with their X-ray image date; it
// follows the «هجري / ميلادي» switch like the queue it was opened from.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ReplacementDialog } from "./subComponents";
import { toReplacementIndexRow } from "../../../../../../data/population/replacementIndexTypes";
import { makePopulationRow } from "../../../../../../data/population/populationTestFixtures";
import { __resetHijriDatesCacheForTests, setHijriDates } from "../../../../../../data/preferences/hijriDateStore";
import type { DistributionEntry } from "../../../../../../data/distribution/distributionTypes";

describe("ReplacementDialog — Hijri switch", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetHijriDatesCacheForTests();
  });
  afterEach(cleanup);

  it("shows each candidate's image date in Hijri while the switch is on", () => {
    setHijriDates(true);
    const candidate = toReplacementIndexRow({ ...makePopulationRow("IMG-R1"), xrayEntryDate: "2026-05-03" });
    render(
      <ReplacementDialog
        state={{ entry: { xrayImageId: "IMG-001", row: makePopulationRow("IMG-001") } as unknown as DistributionEntry, recommended: [candidate], all: [candidate], requestId: "req-1" }}
        error={null}
        busy={false}
        onClose={vi.fn()}
        onSelect={vi.fn()}
      />
    );
    expect(screen.getByText(/16‏\/11‏\/1447 هـ/)).toBeTruthy();
  });
});
