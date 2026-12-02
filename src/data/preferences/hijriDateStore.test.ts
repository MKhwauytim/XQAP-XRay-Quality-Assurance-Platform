/* @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HIJRI_DATE_COLUMN_IDS, HIJRI_DATES_STORAGE_KEY,
  __resetHijriDatesCacheForTests, getHijriDates, resolveDateFormat, setHijriDates, subscribeToHijriDates,
} from "./hijriDateStore";
import { isOwnedKey } from "../storage/storageRegistry";

describe("hijriDateStore", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetHijriDatesCacheForTests();
  });

  it("shows Gregorian dates until the viewer switches", () => {
    expect(getHijriDates()).toBe(false);
  });

  it("remembers the switch across a page load on this browser", () => {
    setHijriDates(true);
    __resetHijriDatesCacheForTests();
    expect(getHijriDates()).toBe(true);
  });

  it("removes the key when switched back, leaving no stale preference", () => {
    setHijriDates(true);
    setHijriDates(false);
    expect(localStorage.getItem(HIJRI_DATES_STORAGE_KEY)).toBeNull();
  });

  it("treats a corrupt stored value as Gregorian", () => {
    localStorage.setItem(HIJRI_DATES_STORAGE_KEY, "{not json");
    expect(getHijriDates()).toBe(false);
  });

  it("notifies subscribers so every open view flips together", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToHijriDates(listener);
    setHijriDates(true);
    unsubscribe();
    setHijriDates(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("is a registered storage location", () => {
    expect(isOwnedKey(HIJRI_DATES_STORAGE_KEY)).toBe(true);
  });
});

describe("resolveDateFormat", () => {
  it("covers the X-ray image date and the declaration date", () => {
    expect([...HIJRI_DATE_COLUMN_IDS].sort()).toEqual(["declarationDate", "xrayEntryDate"]);
  });

  it("switches a case-date column to hijri while the toggle is on", () => {
    expect(resolveDateFormat("xrayEntryDate", "date", true)).toBe("hijri");
    expect(resolveDateFormat("declarationDate", undefined, true)).toBe("hijri");
  });

  it("keeps the column's own format while the toggle is off", () => {
    expect(resolveDateFormat("xrayEntryDate", "month", false)).toBe("month");
    expect(resolveDateFormat("xrayEntryDate", undefined, false)).toBe("date");
  });

  it("never shows Hijri while the switch reads «ميلادي», even from a stored preset", () => {
    expect(resolveDateFormat("xrayEntryDate", "hijri", false)).toBe("date");
  });

  it("leaves workflow timestamps alone even while the toggle is on", () => {
    expect(resolveDateFormat("submittedAt", "datetime", true)).toBe("datetime");
    expect(resolveDateFormat("lastEventAt", undefined, true)).toBe("date");
  });
});
