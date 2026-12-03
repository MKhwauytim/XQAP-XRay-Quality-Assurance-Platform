import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { openZip, rebuildZip } from "../strategicIndicator/zipContainer";
import { worksheetToSourceRows } from "./worksheetRows";
import { listXlsxSheetParts, streamSheetSourceRows } from "./streamingSheetRows";

function workbookBlob(sheets: Record<string, unknown[][]>): Blob {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Blob([bytes]);
}

async function viaSheetJs(blob: Blob, sheetName: string) {
  const wb = XLSX.read(await blob.arrayBuffer(), { type: "array", cellDates: false, cellNF: false, cellStyles: false, cellHTML: false });
  return worksheetToSourceRows(XLSX.utils, wb.Sheets[sheetName]);
}

async function viaStreaming(blob: Blob, sheetName: string) {
  const listing = await listXlsxSheetParts(blob);
  if (!listing) throw new Error("not an xlsx");
  const part = listing.sheets.find((s) => s.name === sheetName);
  if (!part) throw new Error(`no part for ${sheetName}`);
  return streamSheetSourceRows(listing.archive, part.path);
}

/** Swap one sheet's XML for hand-written XML, keeping every other part. */
async function withSheetXml(blob: Blob, sheetXml: string): Promise<Blob> {
  const archive = await openZip(blob);
  return rebuildZip(archive, new Map([["xl/worksheets/sheet1.xml", [new TextEncoder().encode(sheetXml)]]]));
}

const SHEET_OPEN = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>';
const SHEET_CLOSE = "</sheetData></worksheet>";

describe("listXlsxSheetParts", () => {
  it("lists every sheet in workbook order with its XML part and size", async () => {
    const listing = await listXlsxSheetParts(workbookBlob({ "بحري وارد": [["a"], [1]], "بري صادر": [["b"], [2]] }));
    expect(listing?.sheets.map((s) => s.name)).toEqual(["بحري وارد", "بري صادر"]);
    expect(listing?.sheets.every((s) => s.path.startsWith("xl/worksheets/") && s.xmlBytes > 0)).toBe(true);
  });

  it("returns null for a file that is not an xlsx package", async () => {
    expect(await listXlsxSheetParts(new Blob(["معرف الأشعة,اسم المنفذ\n1,جدة"]))).toBeNull();
  });
});

describe("streamSheetSourceRows — parity with the SheetJS path", () => {
  it("produces exactly the rows worksheetToSourceRows produces", async () => {
    const blob = workbookBlob({
      "بحري وارد": [
        ["معرف الأشعة", "اسم المنفذ", "تاريخ البيان", "عدد", "مفسوح", "فارغ", "معرف الأشعة"],
        ["XR-1", "ميناء جدة", 46159, 3.5, true, null, "dup-1"],
        [null, null, null, null, null, null, null],
        ["XR-2", "منفذ البطحاء & <الحديثة>", 46160, -2, false, null, "dup-2"],
        ["  XR-3  ", "", "17/05/2026", 0, null, null, null],
      ],
    });
    const expected = await viaSheetJs(blob, "بحري وارد");
    expect(expected.length).toBe(3);
    expect(await viaStreaming(blob, "بحري وارد")).toEqual(expected);
  });
});

describe("streamSheetSourceRows — XML shapes other writers produce", () => {
  const base = workbookBlob({ S: [["x"], [1]] });

  it("reads inline strings, rich text, formula strings, booleans and errors", async () => {
    const blob = await withSheetXml(base, SHEET_OPEN +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>المعرف</t></is></c><c r="B1" t="inlineStr"><is><r><t>اسم </t></r><r><t xml:space="preserve">المنفذ</t></r></is></c><c r="C1" t="inlineStr"><is><t>ثابت</t></is></c><c r="D1" t="inlineStr"><is><t>خطأ</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>XR-1</t></is></c><c r="B2" t="str"><f>A2</f><v>جدة</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="e"><v>#N/A</v></c></row>' +
      SHEET_CLOSE);
    expect(await viaStreaming(blob, "S")).toEqual([
      { row: { "المعرف": "XR-1", "اسم المنفذ": "جدة", "ثابت": true }, sourceRowNumber: 2 },
    ]);
  });

  it("keeps true spreadsheet line numbers across self-closing and missing rows", async () => {
    const blob = await withSheetXml(base, SHEET_OPEN +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>id</t></is></c></row>' +
      '<row r="2" spans="1:1"/>' +
      '<row r="5"><c r="A5"><v>7</v></c></row>' +
      SHEET_CLOSE);
    expect(await viaStreaming(blob, "S")).toEqual([{ row: { id: 7 }, sourceRowNumber: 5 }]);
  });

  it("accepts attributes in any order and cells without a reference", async () => {
    const blob = await withSheetXml(base, SHEET_OPEN +
      '<row r="1"><c t="inlineStr" s="1" r="A1"><is><t>a</t></is></c><c t="inlineStr"><is><t>b</t></is></c></row>' +
      '<row r="2"><c s="2" r="A2"><v>1</v></c><c><v>2</v></c></row>' +
      SHEET_CLOSE);
    expect(await viaStreaming(blob, "S")).toEqual([{ row: { a: 1, b: 2 }, sourceRowNumber: 2 }]);
  });

  it("keeps every digit of a long numeric id instead of rounding it", async () => {
    const blob = await withSheetXml(base, SHEET_OPEN +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>id</t></is></c></row>' +
      '<row r="2"><c r="A2"><v>123456789012345678</v></c></row>' +
      SHEET_CLOSE);
    expect(await viaStreaming(blob, "S")).toEqual([{ row: { id: "123456789012345678" }, sourceRowNumber: 2 }]);
  });

  it("decodes XML entities and OOXML _xHHHH_ escapes in text", async () => {
    const blob = await withSheetXml(base, SHEET_OPEN +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>note</t></is></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>a &amp; b_x000D_c</t></is></c></row>' +
      SHEET_CLOSE);
    expect(await viaStreaming(blob, "S")).toEqual([{ row: { note: "a & b\rc" }, sourceRowNumber: 2 }]);
  });
});
