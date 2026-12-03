import { describe, expect, it } from "vitest";
import { DATE_FORMAT_LABELS, formatDate } from "./utils";

// ICU puts a right-to-left mark (U+200F) before each "/" — the same marks the
// Gregorian "date" mode carries — so the day stays on the right in an RTL cell.
describe("formatDate — hijri mode (Umm al-Qura)", () => {
  it("converts a Gregorian ISO date to its Umm al-Qura Hijri date", () => {
    expect(formatDate("2026-05-03", "hijri")).toBe("16\u200f/11\u200f/1447 هـ");
  });

  it("keeps the calendar day of a date-only value regardless of time zone", () => {
    // 1 Ramadan 1447 — a month boundary, where a UTC/local slip would show 30/08.
    expect(formatDate("2026-02-18", "hijri")).toBe("01\u200f/09\u200f/1447 هـ");
  });

  it("converts a timestamp using its local calendar day", () => {
    expect(formatDate("2026-05-03T10:15:00", "hijri")).toBe("16\u200f/11\u200f/1447 هـ");
  });

  // Ad-hoc imports keep the operator's own date text, and some exports carry a
  // time of day — every Gregorian spelling the import pipeline understands
  // must convert, not just ISO.
  it.each([
    ["17/05/2026"],
    ["17-05-2026"],
    ["17/05/2026 10:30"],
    ["17/05/2026 12:00:00 ص"],
    ["2026-05-17 09:14:30.000000"],
    ["46159"],
    ["17 مايو 2026"],
  ])("converts the Gregorian date %s", (raw) => {
    expect(formatDate(raw, "hijri")).toBe("30\u200f/11\u200f/1447 هـ");
  });

  it("leaves a value that is already Hijri as it was written", () => {
    expect(formatDate("16/11/1447", "hijri")).toBe("16/11/1447");
    expect(formatDate("1447/11/16", "hijri")).toBe("1447/11/16");
  });

  it("returns unparseable input unchanged", () => {
    expect(formatDate("غير معروف", "hijri")).toBe("غير معروف");
  });

  it("is not offered in the per-column format menu — the queue switch owns it", () => {
    expect(Object.keys(DATE_FORMAT_LABELS)).not.toContain("hijri");
  });
});
