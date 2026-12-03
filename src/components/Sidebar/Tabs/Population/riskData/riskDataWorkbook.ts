import { yieldToMain } from "../../../../../data/storage/yieldToMain";
import { detectDuplicateNormalizedHeaders, normalizeRiskRow } from "./riskDataNormalizer";
import { RISK_COLUMN_ALIASES } from "./riskDataColumns";
import type {
  NormalizedRiskRow,
  RiskSheetSummary,
  RiskSourceRow,
  RiskWorkbookResult,
  ZeroXrayIdDiagnostic
} from "./riskDataTypes";
import { openWorkbookSheets } from "../../../../../data/workbook/workbookSheets";

function normalizeArabicText(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[ـ]/g, "")
    .toLowerCase();
}

const MOVEMENT_TYPE_PATTERNS = ["بحري", "بري", "افراد", "عبور"];

function detectMovementType(sheetName: string): string | null {
  const normalizedSheetName = normalizeArabicText(sheetName);

  for (const pattern of MOVEMENT_TYPE_PATTERNS) {
    const normPattern = normalizeArabicText(pattern);
    if (normalizedSheetName.includes(normPattern)) {
      if (normPattern.includes("بحري")) return "بحري";
      if (normPattern.includes("بري")) return "بري";
      if (normPattern.includes("افراد")) return "افراد";
      if (normPattern.includes("عبور")) return "عبور";
      return pattern;
    }
  }

  // Process every worksheet even when its name is not configured. Using the
  // sheet name as the movement type keeps the rows auditable and avoids forcing
  // users to maintain an exhaustive sheet-name allowlist.
  return sheetName;
}

/**
 * B14: guard against the "silent 0" failure mode — a sheet that parsed rows
 * but accepted none of them because every candidate xrayImageId header the
 * alias list looked for is absent from what the sheet actually has (a stale
 * saved mapping, or header noise the normalizer doesn't strip). Only called
 * when normalizedRowCount is 0 with originalRowCount > 0, so it's a rare
 * diagnostic path, not per-row overhead. Mirrors biDataWorkbook.ts's copy.
 */
function buildZeroXrayIdDiagnostic(
  sourceRows: { row: RiskSourceRow }[],
  columnMappings?: Record<string, string[]>
): ZeroXrayIdDiagnostic {
  const candidateHeaders =
    columnMappings?.xrayImageId ?? RISK_COLUMN_ALIASES.xrayImageId;

  const presentHeaders = new Set<string>();
  for (const { row } of sourceRows.slice(0, 50)) {
    for (const header of Object.keys(row)) {
      presentHeaders.add(header);
    }
  }

  return {
    candidateHeaders: [...candidateHeaders],
    presentHeaders: Array.from(presentHeaders)
  };
}


export async function processRiskWorkbook(
  file: File,
  onProgress?: (stage: string, percent: number) => void,
  columnMappings?: Record<string, string[]>,
  readTuning: { largeSheetBytes?: number } = {}
): Promise<RiskWorkbookResult> {
  onProgress?.("بدء قراءة ملف المخاطر...", 0);
  await yieldToMain();

  const arrayBuffer = await file.arrayBuffer();
  onProgress?.("تحميل البيانات...", 10);
  await yieldToMain();

  // Same reader as the BI file: a sheet too large for SheetJS is streamed
  // instead of silently missing from the workbook (see workbookSheets.ts).
  const book = await openWorkbookSheets(
    file,
    arrayBuffer,
    { cellDates: false, cellNF: false, cellStyles: false, cellHTML: false, WTF: false },
    readTuning
  );
  onProgress?.("تحليل الأوراق...", 30);
  await yieldToMain();

  const allRows: NormalizedRiskRow[] = [];
  const sheetSummaries: RiskSheetSummary[] = [];
  const unknownSheetNames: string[] = [];

  const totalSheets = book.sheetNames.length;
  for (let i = 0; i < totalSheets; i++) {
    const sheetName = book.sheetNames[i];
    const movementType = detectMovementType(sheetName);
    const sheetPercent = Math.round(30 + (i / totalSheets) * 60);

    onProgress?.(`معالجة الورقة "${sheetName}"...`, sheetPercent);
    await yieldToMain();

    if (!movementType) {
      unknownSheetNames.push(sheetName);
      continue;
    }

    // Throws (sheetUnreadableMessage) rather than importing zero rows.
    const sourceRows = await book.readSheet<RiskSourceRow>(sheetName, {
      onProgress: (rowsRead) =>
        onProgress?.(`قراءة الورقة "${sheetName}": ${rowsRead.toLocaleString("en-US")} صف...`, sheetPercent)
    });
    await yieldToMain();

    const normalizedRows: NormalizedRiskRow[] = [];
    const chunkSize = 5000;
    for (let r = 0; r < sourceRows.length; r += chunkSize) {
      const chunk = sourceRows.slice(r, r + chunkSize);
      const mappedChunk = chunk.map(({ row, sourceRowNumber }) =>
        normalizeRiskRow({
          sourceRow: row,
          movementType,
          sourceSheetName: sheetName,
          sourceRowNumber,
          columnMappings
        })
      );
      for (const row of mappedChunk) normalizedRows.push(row);
      if (sourceRows.length > chunkSize) {
        onProgress?.(
          `معالجة الورقة "${sheetName}": تم تحويل ${Math.min(r + chunkSize, sourceRows.length)} / ${sourceRows.length} صف...`,
          Math.round(30 + ((i + r / sourceRows.length) / totalSheets) * 60)
        );
        await yieldToMain();
      }
    }

    const validRows = normalizedRows.filter(
      (row) => row.xrayImageId !== null && row.xrayImageId.trim() !== ""
    );

    const excludedMissingXrayIdCount =
      normalizedRows.length - validRows.length;

    for (const row of validRows) allRows.push(row);

    // Computed ONCE per sheet from the header row — never per data row, so it
    // never touches the per-row hot path normalizeRiskRow runs.
    const duplicateHeaders =
      sourceRows.length > 0
        ? detectDuplicateNormalizedHeaders(Object.keys(sourceRows[0].row))
        : [];

    sheetSummaries.push({
      sheetName,
      movementType,
      originalRowCount: sourceRows.length,
      normalizedRowCount: validRows.length,
      excludedMissingXrayIdCount,
      ...(validRows.length === 0 && sourceRows.length > 0
        ? { zeroIdDiagnostic: buildZeroXrayIdDiagnostic(sourceRows, columnMappings) }
        : {}),
      ...(duplicateHeaders.length > 0 ? { duplicateHeaders } : {})
    });
  }

  const totalOriginalRows = sheetSummaries.reduce(
    (total, sheet) => total + sheet.originalRowCount,
    0
  );

  const totalExcludedMissingXrayIdCount = sheetSummaries.reduce(
    (total, sheet) => total + sheet.excludedMissingXrayIdCount,
    0
  );

  onProgress?.("اكتملت معالجة ملف المخاطر", 100);
  await yieldToMain();

  return {
    rows: allRows,
    sheetSummaries,
    unknownSheetNames,
    totalOriginalRows,
    totalNormalizedRows: allRows.length,
    totalExcludedMissingXrayIdCount
  };
}
