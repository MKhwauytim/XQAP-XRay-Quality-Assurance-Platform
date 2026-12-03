/**
 * Streaming `.xlsx` sheet reader for sheets too large for SheetJS.
 *
 * SheetJS inflates a worksheet's XML into ONE JavaScript string before parsing
 * it. V8 caps a string at 0x1fffffe8 (~536 M) characters, so a BI export of
 * ~400k+ rows × 33 columns (a 500k-row sheet is ~710 MB of XML) cannot be read
 * at all — and outside `WTF` mode SheetJS swallows that `RangeError` and simply
 * leaves the sheet out of `workbook.Sheets`. Even below the cap it builds one
 * object per cell, which is what runs a Web Worker out of memory.
 *
 * Here the sheet is inflated with the native `DecompressionStream` (via
 * `zipContainer`) and cut into `<row>` elements as the bytes arrive, so no
 * string ever holds more than one chunk of rows. Cell values are decoded to
 * exactly what `sheet_to_json(…, { header: 1, raw: true, defval: null })`
 * yields for the same cell, and the shared `rawRowsToSourceRows` then applies
 * the same header/blank-row rules as the SheetJS path — so a sheet reads the
 * same whichever path it takes (pinned by `streamingSheetRows.test.ts`).
 */

import { entryStream, openZip, type ZipArchive } from "../strategicIndicator/zipContainer";
import { columnIndex, unescapeXml } from "../strategicIndicator/sheetXml";
import {
  rawRowsToSourceRows,
  type RawCell,
  type SourceRowWithMeta,
  type WorksheetToSourceRowsOptions,
} from "./worksheetRows";
import { logError } from "../storage/errorLogger";

export type XlsxSheetPart = {
  /** The sheet's display name, as SheetJS reports it in `SheetNames`. */
  name: string;
  /** The worksheet part inside the package, e.g. `xl/worksheets/sheet1.xml`. */
  path: string;
  /** Uncompressed size of the part — what SheetJS would need as one string. */
  xmlBytes: number;
};

export type XlsxSheetListing = { archive: ZipArchive; sheets: XlsxSheetPart[] };

const WORKBOOK_PART = "xl/workbook.xml";
const WORKBOOK_RELS_PART = "xl/_rels/workbook.xml.rels";

/** How often (in rows) a streamed read reports progress. */
const PROGRESS_EVERY_ROWS = 25_000;

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? unescapeXml(match[1]) : null;
}

/** OOXML's own escape for characters XML cannot carry, e.g. `_x000D_` → "\r". */
function unescapeOoxml(text: string): string {
  const xml = unescapeXml(text);
  return xml.includes("_x") ? xml.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : xml;
}

/** Visible text of an `<si>` / `<is>` body: every `<t>`, minus phonetic runs. */
function richText(body: string): string {
  const visible = body.includes("<rPh") ? body.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "") : body;
  let text = "";
  for (const piece of visible.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) text += piece[1] ?? "";
  return unescapeOoxml(text);
}

/** Resolves a relationship target against `xl/`, the folder of the workbook part. */
function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = ["xl"];
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment && segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

async function readPartText(archive: ZipArchive, path: string): Promise<string> {
  return new Response(await entryStream(archive, path)).text();
}

/**
 * The package's sheets, in workbook order, with each one's XML size — or null
 * when the file cannot be listed this way: not an `.xlsx` package (CSV, legacy
 * `.xls`, `.xlsb`), or a runtime without `Blob.stream()`. The caller then reads
 * it with SheetJS exactly as before, so the probe can never fail an import.
 */
export async function listXlsxSheetParts(file: Blob): Promise<XlsxSheetListing | null> {
  try {
    return await readSheetListing(file);
  } catch (error) {
    logError("streamingSheetRows:listXlsxSheetParts", error);
    return null;
  }
}

async function readSheetListing(file: Blob): Promise<XlsxSheetListing | null> {
  let archive: ZipArchive;
  try {
    archive = await openZip(file);
  } catch {
    return null; // Not a ZIP package at all — expected for CSV / .xls.
  }
  if (!archive.byName.has(WORKBOOK_PART) || !archive.byName.has(WORKBOOK_RELS_PART)) return null;

  const rels = new Map<string, string>();
  for (const [tag] of (await readPartText(archive, WORKBOOK_RELS_PART)).matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    if (id && target) rels.set(id, resolveTarget(target));
  }

  const sheets: XlsxSheetPart[] = [];
  for (const [tag] of (await readPartText(archive, WORKBOOK_PART)).matchAll(/<sheet\b[^>]*>/g)) {
    const name = attribute(tag, "name");
    const relId = attribute(tag, "r:id");
    const path = relId ? rels.get(relId) : undefined;
    const entry = path ? archive.byName.get(path) : undefined;
    if (name && path && entry) sheets.push({ name, path, xmlBytes: entry.size });
  }
  return { archive, sheets };
}

/**
 * Calls `onMatch` for every complete match of `pattern` as the stream arrives,
 * keeping only the unmatched tail between chunks. `pattern` must be global and
 * must only match whole elements, so a partial one at a chunk edge is left for
 * the next chunk.
 */
async function scanStream(
  stream: ReadableStream<Uint8Array>,
  pattern: RegExp,
  onMatch: (match: RegExpExecArray) => void
): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  const reader = stream.getReader();
  let buffer = "";
  const drain = () => {
    pattern.lastIndex = 0;
    let consumed = 0;
    for (let match = pattern.exec(buffer); match; match = pattern.exec(buffer)) {
      onMatch(match);
      consumed = pattern.lastIndex;
    }
    if (consumed > 0) buffer = buffer.slice(consumed);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    drain();
  }
  buffer += decoder.decode();
  drain();
}

async function readSharedStringTable(archive: ZipArchive): Promise<string[]> {
  const relsText = await readPartText(archive, WORKBOOK_RELS_PART);
  let path: string | null = null;
  for (const [tag] of relsText.matchAll(/<Relationship\b[^>]*>/g)) {
    if (attribute(tag, "Type")?.endsWith("/sharedStrings")) path = resolveTarget(attribute(tag, "Target") ?? "");
  }
  if (!path || !archive.byName.has(path)) return [];
  const table: string[] = [];
  await scanStream(await entryStream(archive, path), /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g, (match) => {
    table.push(match[1] ? richText(match[1]) : "");
  });
  return table;
}

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

/** One cell's value, exactly as `sheet_to_json(…, { raw: true })` would give it. */
function cellValue(type: string | null, body: string, sharedStrings: readonly string[]): RawCell {
  if (type === "inlineStr") {
    const inline = /<is>([\s\S]*?)<\/is>/.exec(body);
    return inline ? richText(inline[1]) : null;
  }
  const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
  if (raw === undefined || raw === "") return null;
  switch (type) {
    case "s":
      return sharedStrings[Number(raw)] ?? null;
    case "str":
      return unescapeOoxml(raw);
    case "b":
      return raw === "1" || raw === "true";
    case "e":
      return null;
    case "d": {
      const ms = Date.parse(raw);
      return Number.isNaN(ms) ? unescapeOoxml(raw) : (ms - EXCEL_EPOCH_MS) / MS_PER_DAY;
    }
    default: {
      const value = Number(raw);
      if (!Number.isFinite(value)) return unescapeOoxml(raw);
      // Same rule as worksheetRows' preprocessLargeNumbers: an id too long for a
      // double stays text. The XML keeps every digit Excel wrote, so use them.
      if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return /^\d+$/.test(raw) ? raw : String(Math.round(value));
      return value;
    }
  }
}

const ROW_PATTERN = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
const CELL_PATTERN = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

/**
 * The sheet as `sheet_to_json(…, { header: 1, blankrows: true })` rows:
 * index = spreadsheet line − 1, absent lines as empty rows.
 */
async function streamRawRows(
  archive: ZipArchive,
  sheetPath: string,
  sharedStrings: readonly string[],
  onProgress?: (rowsRead: number) => void
): Promise<RawCell[][]> {
  const rows: RawCell[][] = [];
  let lastRowNumber = 0;
  await scanStream(await entryStream(archive, sheetPath), ROW_PATTERN, (rowMatch) => {
    const rowNumber = Number(/\sr="(\d+)"/.exec(rowMatch[1])?.[1] ?? lastRowNumber + 1);
    lastRowNumber = rowNumber;
    while (rows.length < rowNumber - 1) rows.push([]);
    const row: RawCell[] = [];
    let lastColumn = -1;
    for (const cell of (rowMatch[2] ?? "").matchAll(CELL_PATTERN)) {
      const attrs = cell[1];
      const ref = /\sr="([A-Z]+)\d*"/.exec(attrs)?.[1];
      const column = ref ? columnIndex(ref) : lastColumn + 1;
      lastColumn = column;
      while (row.length < column) row.push(null);
      row[column] = cellValue(/\st="([^"]*)"/.exec(attrs)?.[1] ?? null, cell[2] ?? "", sharedStrings);
    }
    rows[rowNumber - 1] = row;
    if (onProgress && rowNumber % PROGRESS_EVERY_ROWS === 0) onProgress(rowNumber);
  });
  return rows;
}

const sharedStringCache = new WeakMap<ZipArchive, Promise<string[]>>();

/**
 * One worksheet of an `.xlsx`, streamed, as the same `{ row, sourceRowNumber }`
 * records `worksheetToSourceRows` returns for it.
 */
export async function streamSheetSourceRows<TSourceRow extends Record<string, unknown>>(
  archive: ZipArchive,
  sheetPath: string,
  options: WorksheetToSourceRowsOptions & { onProgress?: (rowsRead: number) => void } = {}
): Promise<SourceRowWithMeta<TSourceRow>[]> {
  let sharedStrings = sharedStringCache.get(archive);
  if (!sharedStrings) {
    sharedStrings = readSharedStringTable(archive);
    sharedStringCache.set(archive, sharedStrings);
  }
  const rawRows = await streamRawRows(archive, sheetPath, await sharedStrings, options.onProgress);
  return rawRowsToSourceRows<TSourceRow>(rawRows, options);
}
