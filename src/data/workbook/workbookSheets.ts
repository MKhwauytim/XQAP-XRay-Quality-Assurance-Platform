/**
 * One way to read a workbook's sheets as `{ row, sourceRowNumber }` records,
 * whatever the sheet's size.
 *
 * Small sheets go through SheetJS exactly as before. A worksheet whose XML is
 * larger than {@link LARGE_SHEET_XML_BYTES} is streamed instead
 * (`streamingSheetRows.ts`): SheetJS would need that XML as a single string —
 * impossible past V8's ~536 M-character limit (about 400k rows of a 33-column
 * BI export) — and one object per cell, which exhausts a worker's heap well
 * before that. SheetJS is then told to parse only the small sheets.
 *
 * A sheet that neither path can produce is an error, never a silent skip: the
 * old `if (!worksheet) continue` is how a 500k-row BI file used to import as
 * zero rows with no message at all.
 */

import * as XLSX from "xlsx";
import { listXlsxSheetParts, streamSheetSourceRows } from "./streamingSheetRows";
import {
  worksheetToSourceRows,
  type SourceRowWithMeta,
  type WorksheetToSourceRowsOptions,
} from "./worksheetRows";

/**
 * 128 MiB of sheet XML ≈ 95k rows × 33 columns. Well under the string limit,
 * and the point past which SheetJS's per-cell objects start to cost gigabytes.
 */
export const LARGE_SHEET_XML_BYTES = 128 * 1024 * 1024;

export type ReadSheetOptions = WorksheetToSourceRowsOptions & {
  /** Rows read so far, while a large sheet streams (keeps progress watchdogs fed). */
  onProgress?: (rowsRead: number) => void;
};

export type WorkbookSheets = {
  sheetNames: string[];
  /** Sheets read by streaming rather than SheetJS — reported for diagnostics. */
  streamedSheetNames: ReadonlySet<string>;
  /** Reads one sheet. Each sheet's cells are released once read. */
  readSheet<TSourceRow extends Record<string, unknown>>(
    sheetName: string,
    options?: ReadSheetOptions
  ): Promise<SourceRowWithMeta<TSourceRow>[]>;
};

type SheetJsReadOptions = Omit<XLSX.ParsingOptions, "type" | "sheets">;

export function sheetUnreadableMessage(sheetName: string): string {
  return `تعذر قراءة الورقة «${sheetName}» من الملف، ولم تُستورد أي صفوف منها. قد يكون الملف تالفاً أو بصيغة غير مدعومة؛ جرّب حفظه من Excel بصيغة ‎.xlsx‎ ثم أعد رفعه.`;
}

/** A workbook SheetJS has already parsed (CSV, legacy formats, or small `.xlsx`). */
export function sheetJsWorkbookSheets(workbook: XLSX.WorkBook): WorkbookSheets {
  return {
    sheetNames: workbook.SheetNames,
    streamedSheetNames: new Set(),
    async readSheet<TSourceRow extends Record<string, unknown>>(sheetName: string, options: ReadSheetOptions = {}) {
      const worksheet = workbook.Sheets[sheetName];
      if (!worksheet) throw new Error(sheetUnreadableMessage(sheetName));
      const rows = worksheetToSourceRows<TSourceRow>(XLSX.utils, worksheet, options);
      // Free the raw cells — GC can collect them now that we have row objects.
      delete workbook.Sheets[sheetName];
      return rows;
    },
  };
}

export async function openWorkbookSheets(
  file: Blob,
  arrayBuffer: ArrayBuffer,
  readOptions: SheetJsReadOptions,
  { largeSheetBytes = LARGE_SHEET_XML_BYTES }: { largeSheetBytes?: number } = {}
): Promise<WorkbookSheets> {
  const listing = await listXlsxSheetParts(file);
  const large = listing ? listing.sheets.filter((sheet) => sheet.xmlBytes > largeSheetBytes) : [];
  if (!listing || large.length === 0) {
    return sheetJsWorkbookSheets(XLSX.read(arrayBuffer, { type: "array", ...readOptions }));
  }

  const largeByName = new Map(large.map((sheet) => [sheet.name, sheet]));
  const smallNames = listing.sheets.filter((sheet) => !largeByName.has(sheet.name)).map((sheet) => sheet.name);
  const small = sheetJsWorkbookSheets(
    smallNames.length > 0
      ? XLSX.read(arrayBuffer, { type: "array", ...readOptions, sheets: smallNames })
      : { SheetNames: [], Sheets: {} }
  );

  return {
    sheetNames: listing.sheets.map((sheet) => sheet.name),
    streamedSheetNames: new Set(largeByName.keys()),
    readSheet<TSourceRow extends Record<string, unknown>>(sheetName: string, options: ReadSheetOptions = {}) {
      const part = largeByName.get(sheetName);
      return part
        ? streamSheetSourceRows<TSourceRow>(listing.archive, part.path, options)
        : small.readSheet<TSourceRow>(sheetName, options);
    },
  };
}
