import { describe, expect, it } from "vitest";
import type { BrowseDatasetPreset } from "../../../../../../data/preferences/browsePresetStorage";
import { resolveReferralColumnPreset } from "./columnPreset";

const shared: BrowseDatasetPreset = {
  updatedAt: "2026-12-08T09:00:00.000Z",
  columnOrder: ["a", "b", "c"],
  visibleColumns: ["a", "b", "c"],
  widths: { a: 10, b: 10 },
  dateFmt: { b: "short" },
};

// Saved by the employee before the admin turned column "c" on.
const personal: BrowseDatasetPreset = {
  updatedAt: "2026-12-01T09:00:00.000Z",
  columnOrder: ["b", "a", "c"],
  visibleColumns: ["a", "b"],
  widths: { a: 25 },
  dateFmt: {},
};

describe("resolveReferralColumnPreset", () => {
  it("an admin's column change reaches an employee who has a personal layout", () => {
    const p = resolveReferralColumnPreset(shared, personal, false);
    expect(p?.visibleColumns).toEqual(["a", "b", "c"]);
    expect(p?.columnOrder).toEqual(["a", "b", "c"]);
  });

  it("the employee keeps their own widths and date formats", () => {
    const p = resolveReferralColumnPreset(shared, personal, false);
    expect(p?.widths).toEqual({ a: 25, b: 10 });
    expect(p?.dateFmt).toEqual({ b: "short" });
  });

  it("a user who may configure columns keeps their own layout whole", () => {
    expect(resolveReferralColumnPreset(shared, personal, true)).toBe(personal);
  });

  it("falls back to whichever layout exists", () => {
    expect(resolveReferralColumnPreset(undefined, personal, false)).toBe(personal);
    expect(resolveReferralColumnPreset(shared, undefined, false)).toBe(shared);
    expect(resolveReferralColumnPreset(undefined, undefined, false)).toBeUndefined();
  });
});
