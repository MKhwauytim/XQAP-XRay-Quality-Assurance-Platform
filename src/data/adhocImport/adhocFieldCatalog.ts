/**
 * The ad-hoc import module's OWN field catalog.
 *
 * The keys, Arabic labels and seed aliases below are a deliberate LITERAL COPY
 * of `DEFAULT_SYSTEM_FIELDS` / `DEFAULT_MAPPING_TEMPLATE.columnMappings` from
 * `src/data/population/populationConfig.ts` — not an import, and not a read of
 * the workspace's live `config.json`. That is the G8 defect this rework
 * removes: the v1 path called `loadActiveColumnMappings()` (a function that has
 * since been deleted along with `adhocImportMapping.ts`), so an admin editing
 * the Population mapping screen retroactively changed how an ALREADY-SAVED
 * ad-hoc import parsed its rows. A copy drifts, visibly, in a diff; a live read
 * rewrites history silently.
 *
 * `key` matches the corresponding `PreparedPopulationRow` property name
 * wherever one exists, because a later step projects a mapped row onto that
 * type and a renamed key would land the value nowhere.
 *
 * Required field: `xrayImageId` only.
 *
 * The Population catalog also marks `stage` required and v1 inherited that,
 * which made a perfectly legitimate `kind: "sample"` import (a bare list of
 * images to be reviewed) fail every row over a field the file has no reason to
 * carry. `stage` is therefore an ordinary optional field here.
 *
 * `xrayLevelOneResult` and `xrayLevelTwoResult` are optional too (owner,
 * 2026-12-08: a 290-row استثنائية file must enter as 290, not 270 because 20
 * rows had no results yet). A blank result is stored as "" — "not recorded
 * yet" — never as an invented verdict; that is the same rule «إضافة حالات من
 * ملف إكسل إلى شهر» has used since v159.2, and the projection already handles it
 * (`requiredResult` in adhocDistributionBridge.ts). A non-blank value that is
 * neither «سليمة» nor «اشتباه» is still refused, because the value-mapping step
 * can fix it and silently dropping it would lose what the file said.
 */

import type { AdhocField } from "./adhocImportModel";
import { STAGE_KEY_ORDER, STAGE_LABELS_AR } from "../population/stageLabels";

/** The two literal values `PreparedPopulationRow.xrayLevelOne/TwoResult` accept. */
const RESULT_OPTIONS = ["سليمة", "اشتباه"];

/** `PreparedPopulationRow.certScanStatus` (`CertScanMatchStatus`) — exactly these two. */
const CERT_SCAN_OPTIONS = ["Certscan", "NonCertscan"];

/**
 * The canonical stage labels `formatStageLabel` emits, derived from the one
 * fixed definition in `stageLabels.ts` (C1) in canonical order. Unlike the
 * mapping aliases, these labels are a constant, not workspace-editable config,
 * so importing them cannot rewrite an already-saved import's history. The many raw spellings a file may
 * carry (`STAGE_2`, `الثاني`, `2`, …) are `DEFAULT_STAGE_MAPPINGS` aliases and
 * belong in the import's per-value mapping, not here: `options` is what a
 * mapped value must RESOLVE TO, so it holds the canonical four only.
 */
const STAGE_OPTIONS: string[] = STAGE_KEY_ORDER.map((key) => STAGE_LABELS_AR[key]);

export const ADHOC_FIELD_CATALOG: AdhocField[] = [
  {
    key: "xrayImageId",
    labelAr: "معرف الأشعة",
    required: true,
    kind: "text",
    seedAliases: [
      "معرف الأشعة",
      "معرف الاشعة",
      "رقم صورة الأشعة",
      "رقم صورة الاشعة",
      "XRAY_SCAN_ID",
    ],
  },
  {
    key: "xrayEntryDate",
    labelAr: "تاريخ دخول الأشعة",
    required: false,
    kind: "date",
    seedAliases: [
      "تاريخ دخول الأشعة",
      "تاريخ دخول الاشعة",
      "تاريخ الاشعة",
      "تاريخ الأشعة",
    ],
  },
  {
    key: "portCode",
    labelAr: "رمز المنفذ",
    required: false,
    kind: "text",
    seedAliases: ["رمز المنفذ", "المنفذ", "رمز الجمرك", "PORT_CD"],
  },
  {
    key: "portName",
    labelAr: "اسم المنفذ",
    required: false,
    kind: "text",
    seedAliases: ["اسم المنفذ"],
  },
  {
    key: "portType",
    labelAr: "نوع المنفذ",
    required: false,
    kind: "text",
    seedAliases: ["نوع المنفذ"],
  },
  {
    key: "declarationNumber",
    labelAr: "رقم البيان",
    required: false,
    kind: "text",
    seedAliases: ["رقم البيان", "رقم البيان المبدئي"],
  },
  {
    key: "plateOrContainerNumber",
    labelAr: "رقم اللوحة/الحاوية",
    required: false,
    kind: "text",
    seedAliases: [
      "رقم اللوحة",
      "رقم الحاوية",
      "رقم تسلسل الحاوية",
      "PLATE_NO",
      "رقم اللوحة\\الحاوية",
      "رقم اللوحة/الحاوية",
    ],
  },
  {
    key: "chassisNumber",
    labelAr: "رقم الهيكل",
    required: false,
    kind: "text",
    seedAliases: ["رقم الهيكل", "رقم الشاص"],
  },
  // The rest of the Population row's columns (owner, 2026-12-08: ad-hoc cases
  // must carry the same columns as Population processing). Aliases mirror
  // RISK_COLUMN_ALIASES; `projectToDistributionRow` already reads every key.
  {
    key: "transitDeclarationNumber",
    labelAr: "رقم بيان الترانزيت",
    required: false,
    kind: "text",
    seedAliases: ["رقم بيان الترانزيت"],
  },
  {
    key: "declarationDate",
    labelAr: "تاريخ البيان",
    required: false,
    kind: "date",
    seedAliases: ["تاريخ البيان", "تاريخ البيان ميلادي", "تاريخ بيان الترانزيت"],
  },
  {
    key: "declarationHijriDate",
    labelAr: "تاريخ البيان هجري",
    required: false,
    kind: "text",
    seedAliases: ["تاريخ البيان هجري"],
  },
  {
    key: "manifestNumber",
    labelAr: "رقم المانفيست",
    required: false,
    kind: "text",
    seedAliases: ["رقم المانفيست", "رقم المنافيست"],
  },
  {
    key: "manifestType",
    labelAr: "نوع المانفيست",
    required: false,
    kind: "text",
    seedAliases: ["نوع المانفيست", "نوع المنافيست"],
  },
  {
    key: "manifestDate",
    labelAr: "تاريخ المانفيست",
    required: false,
    kind: "date",
    seedAliases: ["تاريخ المانفيست", "تاريخ المنافيست"],
  },
  {
    key: "finalDestination",
    labelAr: "الوجهة النهائية",
    required: false,
    kind: "text",
    seedAliases: ["الوجهة النهائية"],
  },
  {
    key: "movementNumber",
    labelAr: "رقم الحركة",
    required: false,
    kind: "text",
    seedAliases: ["رقم الحركة", "قيد الحركة"],
  },
  {
    key: "movementDate",
    labelAr: "تاريخ الحركة",
    required: false,
    kind: "date",
    seedAliases: ["تاريخ الحركة"],
  },
  {
    key: "movementHijriDate",
    labelAr: "تاريخ الحركة هجري",
    required: false,
    kind: "text",
    seedAliases: ["تاريخ الحركة هجري"],
  },
  {
    key: "entryDate",
    labelAr: "تاريخ الدخول",
    required: false,
    kind: "date",
    seedAliases: ["تاريخ الدخول"],
  },
  {
    key: "exitDate",
    labelAr: "تاريخ الخروج",
    required: false,
    kind: "date",
    seedAliases: ["تاريخ الخروج"],
  },
  {
    key: "xrayLevelOneResult",
    labelAr: "نتيجة المستوى الأول",
    required: false,
    kind: "enum",
    options: RESULT_OPTIONS,
    seedAliases: [
      "نتيجة المستوى الأول",
      "نتيجة المستوى الاول",
      "المستوى الاول",
      "نتيجة المستوى الأول للاشعة",
      "نتيجة المستوى الأول للأشعة",
    ],
  },
  {
    key: "xrayLevelTwoResult",
    labelAr: "نتيجة المستوى الثاني",
    required: false,
    kind: "enum",
    options: RESULT_OPTIONS,
    seedAliases: [
      "نتيجة المستوى الثاني",
      "نتيجة المستوى الثاني للاشعة",
      "المستوى الثاني",
      "نتيجة المستوى الثاني للأشعة",
    ],
  },
  {
    // Its "المستوى" alias is a substring of the L1/L2 headers, so on a file
    // carrying both this field and a result column compete for one header.
    // `autoDetectMapping` settles that by match strength (the result field's
    // verbatim match beats this alias's containment), not by catalog position —
    // the order here just mirrors the Population catalog.
    key: "stage",
    labelAr: "المستوى",
    required: false,
    kind: "enum",
    options: STAGE_OPTIONS,
    seedAliases: ["STAGE", "المستوى"],
  },
  {
    key: "movementType",
    labelAr: "نوع الحركة",
    required: false,
    kind: "text",
    seedAliases: ["نوع الحركة"],
  },
  {
    key: "reportNumber",
    labelAr: "رقم المحضر",
    required: false,
    kind: "text",
    seedAliases: ["رقم المحضر"],
  },
  {
    key: "targetedByRiskEngine",
    labelAr: "مستهدف محرك المخاطر",
    required: false,
    kind: "text",
    seedAliases: [
      "مستهدف محرك المخاطر",
      "مستهدف من محرك المخاطر",
      "استهداف محرك مخاطر",
    ],
  },
  {
    key: "riskMessage",
    labelAr: "رسالة المخاطر",
    required: false,
    kind: "text",
    seedAliases: ["رسالة المخاطر"],
  },
  {
    key: "levelOneEmployee",
    labelAr: "موظف المستوى الأول",
    required: false,
    kind: "text",
    // No entry in `DEFAULT_MAPPING_TEMPLATE.columnMappings` (the regular
    // pipeline fills these from BI, not from the risk sheet's headers), so the
    // aliases here are the label's spelling variants only.
    seedAliases: ["موظف المستوى الأول", "موظف المستوى الاول"],
  },
  {
    key: "levelTwoEmployee",
    labelAr: "موظف المستوى الثاني",
    required: false,
    kind: "text",
    seedAliases: ["موظف المستوى الثاني"],
  },
  {
    // Not in the Population catalog. v1 hardcoded every ad-hoc row to
    // "NonCertscan", which quietly reported CertScan-scanned images as
    // un-scanned in any report that groups by this field. It is a mappable
    // column now (or a declared constant, for a file that is all one or the
    // other).
    key: "certScanStatus",
    labelAr: "حالة CertScan",
    required: false,
    kind: "enum",
    options: CERT_SCAN_OPTIONS,
    seedAliases: [
      "حالة CertScan",
      "CertScan",
      "CERTSCAN",
      "سيرت سكان",
      "حالة سيرت سكان",
    ],
  },
  {
    // Not in the Population catalog either. Feeds
    // `AdhocMonthBinding { kind: "column" }` — but ONLY as an ordinary catalog
    // entry the admin mapped like any other: nothing anywhere may look for a
    // column literally named "شهر الفحص", which is how a per-file header
    // spelling turns into an invisible parsing rule.
    key: "studyMonth",
    labelAr: "شهر الفحص",
    required: false,
    kind: "month",
    seedAliases: [
      "شهر الفحص",
      "شهر الدراسة",
      "الشهر",
      "شهر",
      "تاريخ الفحص",
      "شهر التقرير",
      "STUDY_MONTH",
      "MONTH",
    ],
  },
];

/**
 * «إضافة حالات من ملف إكسل إلى شهر» (v159.2): the same catalog. A case with
 * blank results enters with "" ("not yet recorded"); re-uploading the file with
 * the results fills the blanks in place.
 */
export const EXCEL_INTO_MONTH_FIELD_CATALOG: AdhocField[] = ADHOC_FIELD_CATALOG;

/**
 * Fields «إضافة حالات من ملف إكسل إلى شهر» may fill on a re-upload when the
 * case's stored value is blank (v159.4). Every key is also a
 * `PreparedPopulationRow` field. Excluded: the merge key, `studyMonth` (not
 * stored on the row) and `certScanStatus` (always defaulted, never blank).
 */
export const EXCEL_FILLABLE_FIELDS = [
  "xrayEntryDate", "portCode", "portName", "portType", "declarationNumber", "plateOrContainerNumber",
  "chassisNumber", "xrayLevelOneResult", "xrayLevelTwoResult", "stage", "movementType", "reportNumber",
  "targetedByRiskEngine", "riskMessage", "levelOneEmployee", "levelTwoEmployee",
  "transitDeclarationNumber", "declarationDate", "declarationHijriDate", "manifestNumber", "manifestType",
  "manifestDate", "finalDestination", "movementNumber", "movementDate", "movementHijriDate", "entryDate", "exitDate",
] as const;
export type ExcelFillableField = (typeof EXCEL_FILLABLE_FIELDS)[number];

/**
 * A "no value" placeholder: only whitespace and dash-like marks, in any number —
 * hyphen, the Unicode dashes (‐ ‑ ‒ – — ―), minus (−), Arabic tatweel (ـ) and
 * underscore. Owner, 2026-12-09: cells the app shows with a long dash were
 * counted as filled, so a re-upload never filled them.
 */
const DASH_PLACEHOLDER = /^[\s\-\u2010-\u2015\u2212\u0640_]+$/u;

/**
 * Whether a cell or stored field value counts as empty: missing, blank, or only
 * a dash placeholder. A dash cell in a file projects to "no value", and a field
 * stored with one is filled on a re-upload like a blank.
 */
export function isEmptyCellValue(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== "string") return false;
  return value.trim() === "" || DASH_PLACEHOLDER.test(value);
}

export function getAdhocField(
  catalog: AdhocField[],
  key: string
): AdhocField | undefined {
  return catalog.find((field) => field.key === key);
}
