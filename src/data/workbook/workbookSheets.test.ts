import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { openWorkbookSheets, sheetJsWorkbookSheets } from "./workbookSheets";

const READ_OPTIONS = { cellDates: false, cellNF: false, cellStyles: false, cellHTML: false, WTF: false } as const;

function xlsxBytes(sheets: Record<string, unknown[][]>): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

const SHEETS = {
  "صغيرة": [["معرف الأشعة"], ["XR-1"]],
  "كبيرة": [["معرف الأشعة", "اسم المنفذ"], ["XR-2", "جدة"], ["XR-3", "الدمام"]],
};

describe("openWorkbookSheets", () => {
  it("streams only the sheets above the size limit and reads the rest with SheetJS", async () => {
    const bytes = xlsxBytes(SHEETS);
    const book = await openWorkbookSheets(new Blob([bytes]), bytes, READ_OPTIONS, { largeSheetBytes: 600 });
    expect(book.sheetNames).toEqual(["صغيرة", "كبيرة"]);
    expect([...book.streamedSheetNames]).toEqual(["كبيرة"]);
    expect(await book.readSheet("كبيرة")).toEqual([
      { row: { "معرف الأشعة": "XR-2", "اسم المنفذ": "جدة" }, sourceRowNumber: 2 },
      { row: { "معرف الأشعة": "XR-3", "اسم المنفذ": "الدمام" }, sourceRowNumber: 3 },
    ]);
    expect(await book.readSheet("صغيرة")).toEqual([{ row: { "معرف الأشعة": "XR-1" }, sourceRowNumber: 2 }]);
  });

  it("reads every sheet with SheetJS when none is large", async () => {
    const bytes = xlsxBytes(SHEETS);
    const book = await openWorkbookSheets(new Blob([bytes]), bytes, READ_OPTIONS);
    expect(book.streamedSheetNames.size).toBe(0);
    expect((await book.readSheet("كبيرة")).length).toBe(2);
  });

  it("falls back to SheetJS for a file that is not an xlsx package (legacy .xls)", async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["معرف الأشعة"], ["XR-9"]]), "S");
    const bytes = XLSX.write(wb, { type: "array", bookType: "biff8" }) as ArrayBuffer;
    const book = await openWorkbookSheets(new Blob([bytes]), bytes, READ_OPTIONS, { largeSheetBytes: 0 });
    expect(book.streamedSheetNames.size).toBe(0);
    expect(await book.readSheet(book.sheetNames[0])).toEqual([{ row: { "معرف الأشعة": "XR-9" }, sourceRowNumber: 2 }]);
  });
});

describe("sheetJsWorkbookSheets", () => {
  it("reports a sheet SheetJS could not load instead of skipping it", async () => {
    const book = sheetJsWorkbookSheets({ SheetNames: ["بحري وارد"], Sheets: {} } as unknown as XLSX.WorkBook);
    await expect(book.readSheet("بحري وارد")).rejects.toThrow(/بحري وارد/);
  });
});
